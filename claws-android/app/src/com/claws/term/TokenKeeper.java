package com.claws.term;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

/**
 * 已分配 Token 台账 + 生命周期规则（单例，进程内共享，持久化到 SharedPreferences）。
 *
 * 规则（用户 2026-12-18）：
 *   1. 有效期 10 分钟：时间到 → 删除，原因「时间到」；
 *   2. 金额 > ¥1.1：删除，原因「金额过 1.1」；
 *   3. 新 Token 握手完成：旧 Token 删除，原因「新 Token 已接入完成(双方握手)」。
 *
 * 本类只保存脱敏后的展示串（SK-前三…星号），绝不落明文 SK。
 * 真实分配方 / 用量来源 / 握手信号接入后，调用 allocate / reportSpend / handshakeComplete 即可；
 * TokenKeeperService 每秒 tick 一次负责到期与超额清除。
 */
public final class TokenKeeper {
    /** 单个已分配 Token 的有效期：10 分钟。 */
    public static final long TTL_MS = 10L * 60L * 1000L;
    /** 花费阈值：严格大于 ¥1.1 即清除。 */
    public static final double COST_LIMIT_CNY = 1.1d;

    public static final String REASON_EXPIRED = "时间到";
    public static final String REASON_COST = "金额过 1.1";
    public static final String REASON_HANDSHAKE = "新 Token 已接入完成(双方握手)";
    public static final String REASON_CLEANUP = "轮换清理：活跃密钥>3，删最旧";

    /** 台账变化（分配/清除/用量更新）时发出的包内广播。 */
    public static final String ACTION_CHANGED = "com.claws.term.action.TOKEN_LEDGER_CHANGED";

    private static final String PREFS = "token_keeper";
    private static final String KEY_RECORDS = "records_v1";
    private static final String STATE_ACTIVE = "active";
    private static final String STATE_DELETED = "deleted";

    private static TokenKeeper sInstance;

    /** 对外只读快照。 */
    public static final class Record {
        public final String id;
        public final String masked;
        public final long issuedAt;
        public final double spentCny;
        public final String state;
        public final String reason;
        public final long deletedAt;
        /** v0.89：真实分配信息。rawKey 只用于 POST 给云端 token-agent，绝不写日志。 */
        public final String rawKey;
        public final String name;
        public final String keyFp;
        public final String trackingId;
        public final String sensitiveId;
        public final long createdAtSec;

        Record(String id, String masked, long issuedAt, double spentCny, String state, String reason, long deletedAt,
               String rawKey, String name, String keyFp, String trackingId, String sensitiveId, long createdAtSec) {
            this.id = id;
            this.masked = masked;
            this.issuedAt = issuedAt;
            this.spentCny = spentCny;
            this.state = state;
            this.reason = reason;
            this.deletedAt = deletedAt;
            this.rawKey = rawKey;
            this.name = name;
            this.keyFp = keyFp;
            this.trackingId = trackingId;
            this.sensitiveId = sensitiveId;
            this.createdAtSec = createdAtSec;
        }

        public boolean isActive() { return STATE_ACTIVE.equals(state); }
        public boolean isDeleted() { return STATE_DELETED.equals(state); }
    }

    private static final class Rec {
        String id;
        String masked;
        long issuedAt;
        double spentCny;
        String state = STATE_ACTIVE;
        String reason = "";
        long deletedAt;
        String rawKey = "";
        String name = "";
        String keyFp = "";
        String trackingId = "";
        String sensitiveId = "";
        long createdAtSec = 0L;
    }

    private final Context ctx;
    private final SharedPreferences prefs;
    private final Object lock = new Object();
    private final List<Rec> recs = new ArrayList<>();

    private TokenKeeper(Context c) {
        ctx = c.getApplicationContext();
        prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        synchronized (lock) { loadLocked(); }
    }

    public static TokenKeeper get(Context c) {
        synchronized (TokenKeeper.class) {
            if (sInstance == null) sInstance = new TokenKeeper(c);
            return sInstance;
        }
    }

    /** 分配一个新 Token：立即生效并在 10 分钟后到期。返回脱敏记录（含 id）。 */
    public Record allocate(String rawKey) {
        return allocate(rawKey, System.currentTimeMillis());
    }

    public Record allocate(String rawKey, long now) {
        if (rawKey == null || rawKey.trim().isEmpty()) throw new IllegalArgumentException("raw key is empty");
        long t = now > 0 ? now : System.currentTimeMillis();
        Record snap;
        synchronized (lock) {
            Rec r = new Rec();
            r.id = UUID.randomUUID().toString();
            r.masked = maskToken(rawKey);
            r.issuedAt = t;
            r.spentCny = 0d;
            r.state = STATE_ACTIVE;
            r.reason = "";
            r.deletedAt = 0L;
            recs.add(0, r); // 最新分配的在最上面
            saveLocked();
            snap = snapshotLocked(r);
        }
        changed();
        return snap;
    }

    /**
     * v0.89：登记一把真实从 platform 分配到的 key（带 rawKey 以便发云端 + 删除凭据字段）。
     * rawKey/sensitiveId 只存 app 私有 SharedPreferences；绝不写日志/展示。
     */
    public Record allocateKey(String rawKey, String name, String keyFp, String trackingId, String sensitiveId, long createdAtSec) {
        if (rawKey == null || rawKey.trim().isEmpty()) throw new IllegalArgumentException("raw key is empty");
        long t = System.currentTimeMillis();
        Record snap;
        synchronized (lock) {
            Rec r = new Rec();
            r.id = UUID.randomUUID().toString();
            r.masked = maskToken(rawKey);
            r.issuedAt = t;
            r.spentCny = 0d;
            r.state = STATE_ACTIVE;
            r.reason = "";
            r.deletedAt = 0L;
            r.rawKey = rawKey.trim();
            r.name = name == null ? "" : name;
            r.keyFp = keyFp == null ? "" : keyFp;
            r.trackingId = trackingId == null ? "" : trackingId;
            r.sensitiveId = sensitiveId == null ? "" : sensitiveId;
            r.createdAtSec = createdAtSec;
            recs.add(0, r);
            saveLocked();
            snap = snapshotLocked(r);
        }
        changed();
        return snap;
    }

    /** 云端 REPORTED（到 0.8~0.9）后把旧 key 标成 retired：不再当当前钥，等平台用量 >1.1 再删。 */
    public boolean markRetired(String id, String reason) {
        boolean ok = false;
        synchronized (lock) {
            Rec r = findLocked(id);
            if (r != null && STATE_ACTIVE.equals(r.state)) {
                r.state = "retired";
                r.reason = reason == null ? "" : reason;
                saveLocked();
                ok = true;
            }
        }
        if (ok) changed();
        return ok;
    }

    /** 旧钥清理：调用 platform delete 成功后，把台账记录标 deleted 并保留原因。 */
    public boolean markDeleted(String id, String reason) {
        boolean ok = false;
        synchronized (lock) {
            Rec r = findLocked(id);
            if (r != null && !STATE_DELETED.equals(r.state)) {
                deleteLocked(r, reason == null ? "" : reason, System.currentTimeMillis());
                saveLocked();
                ok = true;
            }
        }
        if (ok) changed();
        return ok;
    }

    /**
     * 上报某把 Token 的累计花费（CNY，由手机端 usage 巡检给出）。
     * 超过 ¥1.1 立即删并记原因「金额过 1.1」。返回是否有变化。
     */
    public boolean reportSpend(String id, double spentCny) {
        if (id == null || Double.isNaN(spentCny) || Double.isInfinite(spentCny) || spentCny < 0) return false;
        boolean updated = false;
        synchronized (lock) {
            Rec r = findLocked(id);
            if (r == null || STATE_DELETED.equals(r.state)) return false;
            if (Double.compare(r.spentCny, spentCny) != 0) {
                r.spentCny = spentCny;
                updated = true;
            }
            if (spentCny > COST_LIMIT_CNY) {
                deleteLocked(r, REASON_COST, System.currentTimeMillis());
                updated = true;
            }
            if (updated) saveLocked();
        }
        if (updated) changed();
        return updated;
    }

    /**
     * 新 Token 握手完成：清除其它仍有效的旧 Token（新 Token 自己保留）。
     * newTokenId 不在台账里时，清除全部有效 Token。返回清除的条数。
     */
    public int handshakeComplete(String newTokenId) {
        int n = 0;
        long now = System.currentTimeMillis();
        synchronized (lock) {
            Rec keep = newTokenId == null ? null : findLocked(newTokenId);
            for (Rec r : recs) {
                if (STATE_DELETED.equals(r.state)) continue;
                if (keep != null && r.id.equals(keep.id)) continue;
                deleteLocked(r, REASON_HANDSHAKE, now);
                n++;
            }
            if (n > 0) saveLocked();
        }
        if (n > 0) changed();
        return n;
    }

    /** 巡检：到期（>= 10 分钟）或超额（> ¥1.1）的有效 Token 记为删除。返回是否有变化。 */
    public boolean tick() {
        return tick(System.currentTimeMillis());
    }

    public boolean tick(long now) {
        int n = 0;
        synchronized (lock) {
            for (Rec r : recs) {
                if (!STATE_ACTIVE.equals(r.state)) continue;
                // v0.89：新规则按金额（platform usage > ¥1.1）删除，不再按旧 10 分钟 TTL 自动到期。
                if (r.spentCny > COST_LIMIT_CNY) {
                    deleteLocked(r, REASON_COST, now);
                    n++;
                }
            }
            if (n > 0) saveLocked();
        }
        if (n > 0) changed();
        return n > 0;
    }

    public List<Record> snapshot() {
        synchronized (lock) {
            List<Record> out = new ArrayList<>(recs.size());
            for (Rec r : recs) out.add(snapshotLocked(r));
            return out;
        }
    }

    /** 某条记录还剩多少毫秒有效期（已删除/到期为 0）。 */
    public static long remainingMs(Record r, long now) {
        if (r == null || !r.isActive()) return 0L;
        long left = r.issuedAt + TTL_MS - now;
        return left > 0L ? left : 0L;
    }

    /**
     * 展示用掩码：保留 SK- 与前 3 位，后面用省略号 + 星号隐藏尾部；
     * 例：sk-abc123... → SK-abc…********。绝不返回完整 key。
     */
    public static String maskToken(String raw) {
        String k = raw == null ? "" : raw.trim();
        String body = k;
        if (k.length() >= 3 && k.substring(0, 3).equalsIgnoreCase("sk-")) body = k.substring(3);
        if (body.isEmpty()) return "SK-…****";
        String head = body.substring(0, Math.min(3, body.length()));
        int stars = Math.max(4, Math.min(12, body.length() - head.length()));
        StringBuilder sb = new StringBuilder("SK-").append(head).append('…');
        for (int i = 0; i < stars; i++) sb.append('*');
        return sb.toString();
    }

    private void deleteLocked(Rec r, String reason, long now) {
        r.state = STATE_DELETED;
        r.reason = reason;
        r.deletedAt = now;
    }

    private Rec findLocked(String id) {
        for (Rec r : recs) if (r.id.equals(id)) return r;
        return null;
    }

    private static Record snapshotLocked(Rec r) {
        return new Record(r.id, r.masked, r.issuedAt, r.spentCny, r.state, r.reason, r.deletedAt,
                r.rawKey, r.name, r.keyFp, r.trackingId, r.sensitiveId, r.createdAtSec);
    }

    private void loadLocked() {
        recs.clear();
        try {
            String s = prefs.getString(KEY_RECORDS, "[]");
            JSONArray arr = new JSONArray(s);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                Rec r = new Rec();
                r.id = o.optString("id", "");
                r.masked = o.optString("masked", "");
                r.issuedAt = o.optLong("issuedAt", 0L);
                r.spentCny = o.optDouble("spentCny", 0d);
                r.state = o.optString("state", STATE_ACTIVE);
                r.reason = o.optString("reason", "");
                r.deletedAt = o.optLong("deletedAt", 0L);
                r.rawKey = o.optString("rawKey", "");
                r.name = o.optString("name", "");
                r.keyFp = o.optString("keyFp", "");
                r.trackingId = o.optString("trackingId", "");
                r.sensitiveId = o.optString("sensitiveId", "");
                r.createdAtSec = o.optLong("createdAtSec", 0L);
                if (!r.id.isEmpty() && !r.masked.isEmpty() && r.issuedAt > 0L) recs.add(r);
            }
        } catch (Throwable ignored) {
            recs.clear();
        }
    }

    private void saveLocked() {
        try {
            JSONArray arr = new JSONArray();
            for (Rec r : recs) {
                JSONObject o = new JSONObject();
                o.put("id", r.id);
                o.put("masked", r.masked);
                o.put("issuedAt", r.issuedAt);
                o.put("spentCny", r.spentCny);
                o.put("state", r.state);
                o.put("reason", r.reason);
                o.put("deletedAt", r.deletedAt);
                o.put("rawKey", r.rawKey);
                o.put("name", r.name);
                o.put("keyFp", r.keyFp);
                o.put("trackingId", r.trackingId);
                o.put("sensitiveId", r.sensitiveId);
                o.put("createdAtSec", r.createdAtSec);
                arr.put(o);
            }
            prefs.edit().putString(KEY_RECORDS, arr.toString()).apply();
        } catch (Throwable ignored) {
        }
    }

    private void changed() {
        try {
            Intent i = new Intent(ACTION_CHANGED);
            i.setPackage(ctx.getPackageName());
            ctx.sendBroadcast(i);
        } catch (Throwable ignored) {
        }
    }
}
