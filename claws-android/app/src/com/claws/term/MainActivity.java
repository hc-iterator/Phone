package com.claws.term;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.Base64;
import android.view.Gravity;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/** ClawsTerm 新版：token -> getTeams -> getHosts{teamId} -> createTerminalTicket{hostId} -> /terminal/ws（含 direct 分支）。 */
public class MainActivity extends Activity implements LocalProxy.AssetSource {
    private static final String API = "https://api.clawsgo.cn";
    private static final String TAG = "ClawsTerm";
    /** 直开那条路保留给新版 WebView 手机（如红米K20）：改 true 即走 ACTION_VIEW；默认 false 走 LocalProxy 降级。 */
    private static final boolean USE_DIRECT = false;
    private EditText tokenBox, inputBox;
    private TextView out;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final OkHttpClient http = new OkHttpClient();
    private WebSocket ws;
    private final StringBuilder outBuf = new StringBuilder();
    private boolean opened = false;
    private void feed(String s) {
        outBuf.append(s);
        if (opened) return;
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("https://[^\\s\"'<>]+").matcher(outBuf);
        String u = null;
        while (m.find()) { String c = m.group(); if (c.contains("/?token=") || c.contains("token=")) u = c; }
        if (u == null) { if (outBuf.length() > 4000) outBuf.delete(0, outBuf.length() - 2000); return; }
        opened = true; final String url = u;
        log("OPEN " + url);
        ui.post(() -> chooseOpen(url));
    }

    // ── 旧 APK 的路：LocalProxy(8099) + 降级 assets + pre-polyfill，在自家 WebView 里加载 ──
    private android.webkit.WebView web;
    private LocalProxy proxy;
    private static final int PROXY_PORT = 8099;

    /** 拿到 DSH URL 后三选一：选浏览器 / 复制链接 / 内置打开（LocalProxy）。 */
    private void chooseOpen(final String url) {
        final String[] items = {"① 选浏览器打开", "② 复制链接", "③ 内置打开（LocalProxy）"};
        new android.app.AlertDialog.Builder(this).setTitle("选择打开方式").setItems(items, (d, which) -> {
            if (which == 0) pickBrowser(url);
            else if (which == 1) copyLink(url);
            else { try { openViaProxy(url); } catch (Throwable e) { log("内置打开失败: " + e); } }
        }).show();
    }

    private void copyLink(String url) {
        try {
            android.content.ClipboardManager cm = (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            cm.setPrimaryClip(android.content.ClipData.newPlainText("DSH URL", url));
            log("链接已复制到剪贴板");
        } catch (Throwable e) { log("复制失败: " + e); }
    }

    private void pickBrowser(final String url) {
        try {
            Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            java.util.List<android.content.pm.ResolveInfo> ris = getPackageManager().queryIntentActivities(view, 0);
            final java.util.List<String> labels = new java.util.ArrayList<>(); final java.util.List<String> pkgs = new java.util.ArrayList<>();
            for (android.content.pm.ResolveInfo ri : ris) { labels.add(String.valueOf(ri.loadLabel(getPackageManager()))); pkgs.add(ri.activityInfo.packageName); }
            if (labels.isEmpty()) { log("没有可处理 https 的浏览器"); return; }
            new android.app.AlertDialog.Builder(this).setTitle("选择浏览器").setItems(labels.toArray(new String[0]), (d, i) -> {
                Intent v = new Intent(Intent.ACTION_VIEW, Uri.parse(url)); v.setPackage(pkgs.get(i));
                try { startActivity(v); } catch (Throwable e) { log("打开浏览器失败: " + e); }
            }).show();
        } catch (Throwable e) { log("列浏览器失败: " + e); }
    }
    private void openViaProxy(String url) {
        try {
            java.net.URL u = new java.net.URL(url);
            String up = u.getProtocol() + "://" + u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : "");
            if (proxy != null) { try { proxy.stop(); } catch (Throwable ignored) {} }
            web = new android.webkit.WebView(this);
            web.getSettings().setJavaScriptEnabled(true);
            web.getSettings().setDomStorageEnabled(true);
            web.getSettings().setDatabaseEnabled(true); web.getSettings().setCacheMode(android.webkit.WebSettings.LOAD_NO_CACHE);
            android.webkit.WebView.setWebContentsDebuggingEnabled(true);
            web.setWebViewClient(new android.webkit.WebViewClient());
            android.webkit.CookieManager.getInstance().setAcceptCookie(true);
            android.webkit.CookieManager.getInstance().removeAllCookies(null);
            android.webkit.CookieManager.getInstance().flush();
            proxy = new LocalProxy(up, this, PROXY_PORT);
            proxy.start();
            setContentView(web);
            String pq = u.getPath() == null || u.getPath().isEmpty() ? "/" : u.getPath();
            if (u.getQuery() != null && !u.getQuery().isEmpty()) pq = pq + "?" + u.getQuery();
            web.loadUrl("http://127.0.0.1:" + PROXY_PORT + pq);
            log("LocalProxy up → " + up + pq.substring(0, Math.min(pq.indexOf('?') < 0 ? pq.length() : pq.indexOf('?'), 60)));
        } catch (Throwable t) { log("LocalProxy 失败: " + t); }
    }

    // LocalProxy.AssetSource
    public byte[] read(String name) {
        try { java.io.InputStream in = getAssets().open(name); java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream(); byte[] b = new byte[16384]; int n; while ((n = in.read(b)) > 0) bo.write(b, 0, n); in.close(); return bo.toByteArray(); }
        catch (Exception e) { return null; }
    }
    public String fetchHome(String url) {
        try { return proxy == null ? null : proxy.fetchHome(url); } catch (Exception e) { return null; }
    }
    public String postProcess(String html) {
        try {
            if (html == null) return null;
            html = html.replace("(globalThis.__DSH_BOOT_READY__ ??= Promise.withResolvers())", "(globalThis.__DSH_BOOT_READY__ || (globalThis.__DSH_BOOT_READY__ = Promise.withResolvers()))"); html = java.util.regex.Pattern.compile("globalThis\\.__DSH_BOOT_READY__\\s*\\?\\?=\\s*Promise\\.withResolvers\\(\\)").matcher(html).replaceAll("(globalThis.__DSH_BOOT_READY__ || (globalThis.__DSH_BOOT_READY__ = Promise.withResolvers()))"); android.util.Log.i("ClawsTerm", "fetchHome rewritten, still ??= : " + html.contains("??="));
            byte[] pb = read("dsh/pre-polyfill.js");
            if (pb != null) {
                int at = html.indexOf("<script"); if (at < 0) at = html.indexOf("</head>");
                if (at >= 0) html = html.substring(0, at) + "<script>" + new String(pb, "UTF-8") + "</script>" + html.substring(at);
            }
            return html;
        } catch (Exception e) { return null; }
    }
    private String hostId, url, ticket, directUrl;
    private boolean direct = false;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        LinearLayout root = new LinearLayout(this); root.setOrientation(LinearLayout.VERTICAL); root.setPadding(24, 48, 24, 24);
        tokenBox = new EditText(this); tokenBox.setHint("clawsgo_token（手输）"); tokenBox.setSingleLine(true);
        try { tokenBox.setText(getSharedPreferences("clawsgo", MODE_PRIVATE).getString("clawsgo_token", "")); } catch (Throwable ignored) {}
        Button go = new Button(this); go.setText("连接");
        ScrollView sv = new ScrollView(this); out = new TextView(this); out.setTextIsSelectable(true); out.setTextSize(12); sv.addView(out);
        inputBox = new EditText(this); inputBox.setHint("终端输入（回车发送）"); inputBox.setImeOptions(EditorInfo.IME_ACTION_SEND);
        root.addView(tokenBox); root.addView(go); root.addView(sv, new LinearLayout.LayoutParams(-1, 0, 1f)); root.addView(inputBox);
        setContentView(root);
        go.setOnClickListener(v -> new Thread(this::connect).start());
        inputBox.setOnEditorActionListener((v, a, e) -> { sendInput(inputBox.getText().toString() + "\n"); inputBox.setText(""); return true; });
    }

    private void log(String s) { ui.post(() -> { out.append(s + "\n"); }); }

    private static JSONObject data(JSONObject r) throws Exception {
        if (r.has("error") && !r.isNull("error")) throw new Exception("error: " + r.optJSONObject("error"));
        return r.optJSONObject("data") == null ? r : r.getJSONObject("data");
    }
    private JSONObject rpc(String name, JSONObject p) throws Exception {
        String body = new JSONObject().put("data", p).toString();
        HttpURLConnection c = (HttpURLConnection) new URL(API + "/api/" + name).openConnection();
        c.setRequestMethod("POST"); c.setConnectTimeout(15000); c.setReadTimeout(30000); c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json");
        String tk = tokenBox.getText().toString().trim();
        if (!tk.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + tk);
        if (hostId != null && !hostId.isEmpty()) c.setRequestProperty("x-team-id", hostId);
        try (OutputStream o = c.getOutputStream()) { o.write(body.getBytes(StandardCharsets.UTF_8)); }
        StringBuilder sb = new StringBuilder(); int code = c.getResponseCode();
        try (BufferedReader rd = new BufferedReader(new InputStreamReader(code >= 400 ? c.getErrorStream() : c.getInputStream(), StandardCharsets.UTF_8))) {
            String l; while ((l = rd.readLine()) != null) sb.append(l);
        }
        String nt = c.getHeaderField("set-auth-token");
        if (nt != null && !nt.isEmpty()) { tokenBox.post(() -> tokenBox.setText(nt)); getSharedPreferences("clawsgo", MODE_PRIVATE).edit().putString("clawsgo_token", nt).apply(); }
        return new JSONObject(sb.toString());
    }

    private static String teamId(JSONObject d) throws Exception {
        JSONArray a = d.optJSONArray("teams"); if (a == null) a = d.optJSONArray("items");
        JSONObject t = a.getJSONObject(0); return t.optString("id", t.optString("teamId", ""));
    }

    private void connect() {
        try {
            String tk = tokenBox.getText().toString().trim();
            getSharedPreferences("clawsgo", MODE_PRIVATE).edit().putString("clawsgo_token", tk).apply();
            if (tk.isEmpty()) { log("缺少 token（手输）"); return; }
            String teamId = teamId(data(rpc("getTeams", new JSONObject())));
            hostId = teamId;
            JSONObject hd = data(rpc("getHosts", new JSONObject().put("teamId", teamId)));
            JSONArray hosts = hd.optJSONArray("hosts"); if (hosts == null && hd.optJSONArray("items") != null) hosts = hd.optJSONArray("items");
            if (hosts == null && hd.has("id")) { hostId = hd.optString("id"); }
            else if (hosts != null && hosts.length() > 0) {
                JSONObject first = hosts.getJSONObject(0); hostId = first.optString("id", first.optString("hostId", ""));
                boolean picked = false;
                for (int i = 0; i < hosts.length(); i++) { JSONObject h = hosts.getJSONObject(i); if (h.optBoolean("online") && "cloud".equals(h.optString("kind"))) { hostId = h.optString("id", hostId); picked = true; break; } }
                if (!picked) for (int i = 0; i < hosts.length(); i++) { JSONObject h = hosts.getJSONObject(i); if (h.optBoolean("online")) { hostId = h.optString("id", hostId); break; } }
            }
            log("teamId=" + teamId + " hostId=" + hostId);
            // 冷启动唤醒：先 openHostView{hostId} 把停机/注销的 VM 叫起来，再取 terminal ticket
            try { JSONObject hv = data(rpc("openHostView", new JSONObject().put("hostId", hostId))); log("openHostView ok (url/password 已取)"); } catch (Throwable he) { log("openHostView 失败（继续取票）: " + he); }
            JSONObject td = data(rpc("createTerminalTicket", new JSONObject().put("hostId", hostId).put("direct", false)));
            ticket = td.optString("ticket", "");
            JSONObject d = td.optJSONObject("direct");
            if (d != null && d.optString("ticket", "").length() > 0) directUrl = "ws://127.0.0.1:" + d.optInt("port") + "/terminal/ws?ticket=" + d.optString("ticket") + "&cols=80&rows=24"; else directUrl = "ws://127.0.0.1:" + td.optInt("port") + "/terminal/ws?ticket=" + ticket + "&cols=80&rows=24";
            url = "wss://api.clawsgo.cn/terminal/ws?ticket=" + ticket + "&cols=80&rows=24";
            log("ticket 到手 len=" + ticket.length());
            Request req = new Request.Builder().url(direct ? directUrl : url).build();
            ws = http.newWebSocket(req, new WebSocketListener() {
                @Override public void onOpen(final WebSocket w, Response r) {
                    log("ws connected"); sendInput("bash ~/up.sh\n");
                    // 轮询读 token；拿到 URL 就打开
                    final int[] n = {0};
                    final Runnable poll = new Runnable() { @Override public void run() {
                        if (opened || n[0] >= 40) return; n[0]++; sendInput("cat /tmp/dsh_token.txt\n"); ui.postDelayed(this, 1500);
                    } };
                    ui.postDelayed(poll, 2500);
                }
                @Override public void onMessage(WebSocket w, String text) {
                    try { JSONObject j = new JSONObject(text); String t = j.optString("t");
                        if ("data".equals(t)) {
                            byte[] raw = Base64.decode(j.optString("d"), Base64.DEFAULT);
                            String s = new String(raw, StandardCharsets.UTF_8); log(s); feed(s);
                        } else if ("exit".equals(t) || "detached".equals(t)) log("[ws " + t + "]");
                    } catch (Throwable ignored) {}
                }
                @Override public void onFailure(WebSocket w, Throwable t, Response r) { log("ws fail: " + t.getMessage()); }
                @Override public void onClosed(WebSocket w, int code, String reason) { log("ws closed " + code); }
            });
        } catch (Throwable t) { log("connect 失败: " + t); }
    }
    private void sendInput(String s) {
        if (ws == null) return;
        String b64 = Base64.encodeToString(s.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
        ws.send("{\"t\":\"input\",\"d\":\"" + b64 + "\"}");
    }
}
