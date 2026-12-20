package com.claws.term;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.UUID;

/**
 * v0.89：DeepSeek platform 网页 API 的最小客户端。
 * token = 用户粘贴的 platform.deepseek.com 的 localStorage.userToken 的 value（Bearer）。
 * 只做：列 key、project/list（找默认项目）、create key、delete key、按 api key 的 CNY 用量。
 * 不打印 token/key。
 */
final class DeepSeekPlatform {
    static final String BASE = "https://platform.deepseek.com";

    private DeepSeekPlatform() {}

    private static HttpURLConnection open(String path, String token, String method) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(BASE + path).openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(15000);
        c.setRequestMethod(method);
        c.setRequestProperty("Authorization", "Bearer " + token);
        c.setRequestProperty("Accept", "application/json");
        c.setRequestProperty("Origin", "https://platform.deepseek.com");
        c.setRequestProperty("Referer", "https://platform.deepseek.com/");
        c.setRequestProperty("x-ds-trace-id", UUID.randomUUID().toString());
        return c;
    }

    private static JSONObject read(HttpURLConnection c) throws Exception {
        int code = c.getResponseCode();
        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
        StringBuilder sb = new StringBuilder();
        if (in != null) {
            BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
            String l;
            while ((l = r.readLine()) != null) sb.append(l);
            r.close();
        }
        JSONObject o;
        try { o = new JSONObject(sb.toString()); }
        catch (Exception e) { throw new Exception("platform HTTP " + code + " non-JSON: " + sb.toString().substring(0, Math.min(200, sb.length()))); }
        if (code != 200) throw new Exception("platform HTTP " + code + " " + o.optString("message", o.optString("msg", "")));
        return o;
    }

    static JSONObject get(String path, String token) throws Exception {
        HttpURLConnection c = open(path, token, "GET");
        try { return read(c); } finally { try { c.disconnect(); } catch (Throwable ignored) {} }
    }

    static JSONObject post(String path, String token, JSONObject body) throws Exception {
        HttpURLConnection c = open(path, token, "POST");
        try {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            byte[] b = body.toString().getBytes(StandardCharsets.UTF_8);
            OutputStream os = c.getOutputStream();
            try { os.write(b); } finally { try { os.close(); } catch (Throwable ignored) {} }
            return read(c);
        } finally { try { c.disconnect(); } catch (Throwable ignored) {} }
    }

    /** 取 data.biz_data；顶层 code!=0 或 data.biz_code!=0 都算错（不打印 token）。 */
    static JSONObject biz(JSONObject resp) throws Exception {
        int code = resp.optInt("code", 0);
        if (code != 0) throw new Exception("platform code=" + code + " msg=" + resp.optString("msg", resp.optString("message", "")));
        JSONObject data = resp.optJSONObject("data");
        if (data == null) throw new Exception("platform: no data");
        int bc = data.optInt("biz_code", 0);
        if (bc != 0) throw new Exception("platform biz_code=" + bc + " " + data.optString("biz_msg", data.optString("msg", data.optString("message", ""))));
        JSONObject bd = data.optJSONObject("biz_data");
        return bd == null ? new JSONObject() : bd;
    }

    static JSONArray getApiKeys(String token) throws Exception {
        JSONObject bd = biz(get("/api/v0/users/get_api_keys", token));
        JSONArray a = bd.optJSONArray("api_keys");
        return a == null ? new JSONArray() : a;
    }

    /** 项目列表里挑默认项目 id（create API key 用）；没有就 null（调用方会尝试不带 project_id）。 */
    static String getDefaultProjectId(String token) throws Exception {
        JSONObject bd = biz(get("/api/v0/project/list", token));
        JSONArray a = bd.optJSONArray("projects");
        if (a == null) a = bd.optJSONArray("items");
        if (a == null) {
            for (Iterator<String> it = bd.keys(); it.hasNext(); ) {
                String k = it.next();
                JSONArray v = bd.optJSONArray(k);
                if (v != null) { a = v; break; }
            }
        }
        if (a == null) return null;
        String first = null;
        for (int i = 0; i < a.length(); i++) {
            JSONObject p = a.optJSONObject(i);
            if (p == null) continue;
            String id = p.optString("id", p.optString("project_id", ""));
            if (id.isEmpty()) continue;
            if ("DEFAULT".equals(p.optString("type", ""))) return id;
            if (first == null) first = id;
        }
        return first;
    }

    /** 创建 key；返回 biz_data.api_key（sensitive_id 是刚创建的 key 原文，只在创建这一次返回）。 */
    static JSONObject createApiKey(String token, String name, String projectId) throws Exception {
        JSONObject body = new JSONObject();
        body.put("action", "create");
        body.put("name", name);
        body.put("redacted_key", JSONObject.NULL);
        body.put("created_at", JSONObject.NULL);
        body.put("tracking_id", JSONObject.NULL);
        body.put("is_exp", false);
        if (projectId != null && !projectId.isEmpty()) body.put("project_id", projectId);
        JSONObject bd = biz(post("/api/v0/users/edit_api_keys", token, body));
        JSONObject apiKey = bd.optJSONObject("api_key");
        if (apiKey == null) throw new Exception("platform create: no api_key");
        return apiKey;
    }

    static boolean deleteApiKey(String token, String sensitiveId, long createdAtSec, String trackingId) throws Exception {
        JSONObject body = new JSONObject();
        body.put("action", "delete");
        body.put("name", JSONObject.NULL);
        body.put("redacted_key", sensitiveId);
        body.put("created_at", createdAtSec);
        body.put("tracking_id", trackingId);
        biz(post("/api/v0/users/edit_api_keys", token, body));
        return true;
    }

    /** 某 tracking id 从 startSec 到 endSec 的 CNY 累计 cost（解析 data[].series/functionSeries 里所有 bucket.cost）。 */
    static double usageCostCny(String token, String trackingId, long startSec, long endSec) throws Exception {
        // 平台要求 start/end 对齐到整点桶（否则 biz_code=1 INVALID_PARAM）；向下取整到 3600 秒。
        startSec = (startSec / 3600L) * 3600L;
        endSec = (endSec / 3600L) * 3600L;
        if (endSec < startSec) endSec = startSec;
        // 平台不接受空区间（start==end → INVALID_PARAM）；至少给 1 小时桶。
        if (endSec - startSec < 3600L) startSec = endSec - 3600L;
        String q = "/api/v0/usage/by_api_key/cost?start=" + startSec + "&end=" + endSec + "&tz=28800"
                + (trackingId != null && !trackingId.isEmpty() ? "&api_key_tracking_id=" + URLEncoder.encode(trackingId, "UTF-8") : "");
        JSONObject bd = biz(get(q, token));
        double total = 0;
        JSONArray data = bd.optJSONArray("data");
        if (data != null) {
            for (int i = 0; i < data.length(); i++) {
                JSONObject cur = data.optJSONObject(i);
                if (cur == null) continue;
                String currency = cur.optString("currency", "");
                if (!currency.isEmpty() && !"CNY".equalsIgnoreCase(currency)) continue;
                total += sumCost(cur);
            }
        }
        return total;
    }

    private static double sumCost(Object node) {
        if (node == null) return 0;
        if (node instanceof JSONObject) {
            JSONObject o = (JSONObject) node;
            double s = 0;
            for (Iterator<String> it = o.keys(); it.hasNext(); ) {
                String k = it.next();
                Object v = o.opt(k);
                if (v instanceof Number || v instanceof String) {
                    if ("cost".equals(k)) {
                        try { s += Double.parseDouble(String.valueOf(v)); } catch (Throwable ignored) {}
                    }
                } else s += sumCost(v);
            }
            return s;
        }
        if (node instanceof JSONArray) {
            JSONArray a = (JSONArray) node;
            double s = 0;
            for (int i = 0; i < a.length(); i++) s += sumCost(a.opt(i));
            return s;
        }
        return 0;
    }
}
