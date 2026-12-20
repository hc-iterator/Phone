package com.claws.term;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * v0.89：云主机 token-agent 的控制 API 客户端（经 dsh_gate 3400 的 /__token/*）。
 * 契约见 _agents/token-agent/给本地侧-接口契约.md。
 * 请求头 X-Token-Agent-Secret = 从云主机 /tmp/token_agent.secret 读到的值（不打印、不落盘）。
 */
final class DshTokenAgent {
    private DshTokenAgent() {}

    /** 与 token_agent.py 的 keyFp 算法一致：sha256(key UTF-8) 的 hex 前 16 位。 */
    static String fingerprint(String key) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] d = md.digest(key.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 8; i++) sb.append(String.format("%02x", d[i] & 0xFF));
            return sb.toString();
        } catch (Throwable t) {
            return "";
        }
    }

    static JSONObject status(String base, String secret) throws Exception {
        return request(base + "/__token/status", secret, null);
    }

    /** v0.90：3300 前门滚动码：GET /__token/door/code?client=phone → {ok, code, counter, window}。 */
    static JSONObject doorCode(String base, String secret) throws Exception {
        JSONObject r = request(base + "/__token/door/code?client=phone", secret, null);
        if (!r.optBoolean("ok", false)) throw new Exception("door code not ok");
        return r;
    }

    /** POST /__token/key {"key":...}；返回响应 JSON（ok=true / unchanged / 409 stale_key 都从返回码抛出）。 */
    static JSONObject setKey(String base, String secret, String key) throws Exception {
        JSONObject body = new JSONObject();
        body.put("key", key);
        return request(base + "/__token/key", secret, body.toString());
    }

    private static JSONObject request(String url, String secret, String postJson) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(5000);
            c.setReadTimeout(8000);
            c.setRequestProperty("X-Token-Agent-Secret", secret == null ? "" : secret);
            c.setRequestProperty("Accept", "application/json");
            if (postJson == null) {
                c.setRequestMethod("GET");
            } else {
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                byte[] b = postJson.getBytes(StandardCharsets.UTF_8);
                OutputStream os = c.getOutputStream();
                try { os.write(b); } finally { try { os.close(); } catch (Throwable ignored) {} }
            }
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
            catch (Exception e) { throw new Exception("token-agent HTTP " + code + " non-JSON"); }
            if (code != 200) throw new Exception("token-agent HTTP " + code + " " + o.optString("error", o.optString("message", "")));
            return o;
        } finally {
            try { c.disconnect(); } catch (Throwable ignored) {}
        }
    }
}
