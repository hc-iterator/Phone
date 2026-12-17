package com.claws.term;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

/**
 * 本地反向代理：WebView 连 127.0.0.1，再由这里转发到云端。
 *
 * 为什么需要它：WebViewClient.shouldInterceptRequest 会把流式响应缓冲起来，
 * 而老 WebView 又跑不了现代语法，所以静态资源与首页都在本地改写，
 * 其余请求（含 WebSocket）原样转给云端。
 *
 * 关键教训：
 *  1. Android 的 HttpURLConnection 会无视 setRequestProperty("Cookie", ...)，
 *     即使 CookieHandler 置空也一样 —— 所以所有出网请求都用 SSLSocket 手写。
 *  2. POST/PUT 必须转发请求体，否则云端一律回 400。
 */
final class LocalProxy {

    interface AssetSource {
        default String postProcess(String html) { return html; }

        byte[] read(String name);
        String fetchHome(String url);
    }

    private final String upstreamBase;
    private final AssetSource assets;
    private final int port;
    private volatile String cloudCookie;
    private ServerSocket server;

    LocalProxy(String upstreamBase, AssetSource assets, int port) {
        this.upstreamBase = upstreamBase.endsWith("/")
                ? upstreamBase.substring(0, upstreamBase.length() - 1) : upstreamBase;
        this.assets = assets;
        this.port = port;
    }

    String cookie() { return cloudCookie; }

    /** 由 MainActivity 从 WebView 的 CookieManager 取到后交进来。 */
    void setCookie(String cookies) {
        if (cookies == null || cookies.isEmpty()) return;
        cloudCookie = cookies;
        android.util.Log.d("CludeDSH-proxy", "已接收 WebView 的 cookie（" + cookies.length() + " 字符）");
    }

    void start() throws IOException {
        server = new ServerSocket(port, 50, java.net.InetAddress.getByName("127.0.0.1"));
        Thread t = new Thread(() -> {
            while (!server.isClosed()) {
                try {
                    Socket s = server.accept();
                    new Thread(() -> handle(s), "proxy-conn").start();
                } catch (IOException e) {
                    if (server.isClosed()) break;
                }
            }
        }, "local-proxy");
        t.setDaemon(true);
        t.start();
        android.util.Log.d("CludeDSH-proxy", "listening on 127.0.0.1:" + port);
    }

    void stop() {
        try { if (server != null) server.close(); } catch (IOException ignored) { }
    }

    // ------------------------------------------------------------ 单个连接

    private void handle(Socket socket) {
        try (Socket s = socket) {
            InputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = s.getOutputStream();

            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String target = parts[1];

            Map<String, String> headers = new HashMap<>();
            StringBuilder rawHead = new StringBuilder();
            rawHead.append(requestLine).append("\r\n");
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                rawHead.append(line).append("\r\n");
                int c = line.indexOf(':');
                if (c > 0) headers.put(line.substring(0, c).trim().toLowerCase(), line.substring(c + 1).trim());
            }
            rawHead.append("\r\n");

            String path = target;
            String query = null;
            int q = target.indexOf('?');
            if (q >= 0) {
                path = target.substring(0, q);
                query = target.substring(q + 1);
            }

            // WebSocket 升级 → 隧道
            if (headers.containsKey("upgrade")
                    && "websocket".equalsIgnoreCase(headers.get("upgrade"))) {
                tunnelWebSocket(target, headers, in, out);
                return;
            }

            // 静态资源 / 插件包 → 本地降级版
            byte[] local = null;
            String mime = null;
            if (path.startsWith("/plugins") && query != null && query.contains("@deepseek-ai/")) {
                String which = null;
                if (query.contains("dsh-client-modules")) which = "dsh/plugins/combo3.out.js";
                else if (query.contains("dsh-api-gateway")) which = "dsh/plugins/combo1.out.js";
                else if (query.contains("dsh-webui-mobile")) which = null; // 本地无 mobile 插件降级包 → 走 forward 取上游
                else which = null; // 其它插件本地组合没有 → 不兜底 combo2，一律 forward 上游
                if (which != null) {
                    local = assets.read(which);
                    mime = "application/javascript; charset=utf-8";
                }
                android.util.Log.i("CludeDSH-proxy", "plugin " + (which != null ? "local " + which + " hit=" + (local != null) : "no local combo -> forward") + " q=" + query);
            } else if (path.startsWith("/assets/")) {
                local = assets.read("dsh" + path);
                mime = mimeOf(path);
            } else if ("/".equals(path) || "/index.html".equals(path)) {
                String html = assets.fetchHome(upstreamBase + "/" + (query != null ? "?" + query : ""));
                if (html != null) {
                    local = html.getBytes("UTF-8");
                    mime = "text/html; charset=utf-8";
                }
            }

            if (local != null) {
                writeResponse(out, 200, mime, local);
                return;
            }

            forward(method, target, headers, in, out);
        } catch (Exception e) {
            android.util.Log.e("CludeDSH-proxy", "handle failed: " + e);
        }
    }

    /** 用 SSLSocket 取首页 HTML（HttpURLConnection 传不了 cookie，见 forward 的注释）。 */
    String fetchHome(String url) {
        javax.net.ssl.SSLSocket s = null;
        try {
            URL u = new URL(url);
            int uPort = u.getPort() > 0 ? u.getPort() : 443;
            javax.net.ssl.SSLSocketFactory sf =
                    (javax.net.ssl.SSLSocketFactory) javax.net.ssl.SSLSocketFactory.getDefault();
            s = (javax.net.ssl.SSLSocket) sf.createSocket(u.getHost(), uPort);
            try { javax.net.ssl.SSLParameters p = s.getSSLParameters(); p.getClass().getMethod("setApplicationProtocols", String[].class).invoke(p, (Object)new String[]{"http/1.1"}); s.setSSLParameters(p); } catch (Throwable t) { android.util.Log.w("CludeDSH-proxy", "ALPN pin failed: " + t); }
            s.setSoTimeout(30000);
            s.startHandshake();

            String path = u.getFile();
            if (path == null || path.isEmpty()) path = "/";
            StringBuilder req = new StringBuilder();
            req.append("GET ").append(path).append(" HTTP/1.1\r\n");
            req.append("Host: ").append(u.getHost()).append("\r\n");
            if (cloudCookie != null) { req.append("X-DSH-Cookie: ").append(cloudCookie).append("\r\n"); req.append("Cookie: ").append(cloudCookie).append("\r\n"); }
            req.append("Accept: text/html\r\n");
            req.append("Accept-Encoding: identity\r\n");
            req.append("Connection: close\r\n\r\n");

            OutputStream so = s.getOutputStream();
            so.write(req.toString().getBytes("UTF-8"));
            so.flush();

            InputStream si = s.getInputStream();
            ByteArrayOutputStream all = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = si.read(buf)) > 0) all.write(buf, 0, n);
            byte[] raw = all.toByteArray();

            // 跳过响应头
            int bodyAt = -1;
            for (int i = 0; i + 3 < raw.length; i++) {
                if (raw[i] == '\r' && raw[i + 1] == '\n' && raw[i + 2] == '\r' && raw[i + 3] == '\n') {
                    bodyAt = i + 4;
                    break;
                }
            }
            if (bodyAt < 0) return null;
            // 响应可能是 chunked：每段以十六进制长度开头，必须解码，
            // 否则 chunk 头会被当成 HTML 内容，把 <head> 之类结构吃坏。
            String origHead = new String(raw, 0, bodyAt, "UTF-8");
            for (String line : origHead.split("\r\n")) { if (line.toLowerCase().startsWith("set-cookie:")) { String v = line.substring(11).trim(); int sc = v.indexOf(';'); if (sc > 0) v = v.substring(0, sc); v = v.replace("<!-- -->", "").trim(); if (!v.isEmpty()) cloudCookie = v; } }
            String headerText = new String(raw, 0, bodyAt, "UTF-8").toLowerCase();
            if (headerText.contains("transfer-encoding: chunked")) {
                ByteArrayOutputStream decoded = new ByteArrayOutputStream();
                int p = bodyAt;
                while (p < raw.length) {
                    int lineEnd = -1;
                    for (int i = p; i + 1 < raw.length; i++) {
                        if (raw[i] == '\r' && raw[i + 1] == '\n') { lineEnd = i; break; }
                    }
                    if (lineEnd < 0) break;
                    String lenStr = new String(raw, p, lineEnd - p, "UTF-8").trim();
                    int semi = lenStr.indexOf(';');
                    if (semi >= 0) lenStr = lenStr.substring(0, semi).trim();
                    int chunkLen;
                    try { chunkLen = Integer.parseInt(lenStr, 16); } catch (Exception e) { break; }
                    if (chunkLen <= 0) break;
                    p = lineEnd + 2;
                    if (p + chunkLen > raw.length) chunkLen = raw.length - p;
                    decoded.write(raw, p, chunkLen);
                    p += chunkLen + 2;
                }
                raw = decoded.toByteArray();
                bodyAt = 0;
            }
            String statusLine = origHead.split("\r\n")[0].trim();
            android.util.Log.w("CludeDSH-proxy", "fetchHome " + path + " -> [" + statusLine + "] raw=" + raw.length + " cookie=" + (cloudCookie != null));
            if (statusLine.contains(" 301 ") || statusLine.contains(" 302 ") || statusLine.contains(" 303 ") || statusLine.contains(" 307 ") || statusLine.contains(" 308 ")) {
                String base = u.getProtocol() + "://" + u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : "") + "/";
                try { if (s != null) s.close(); } catch (Exception ignored) { }
                s = null;
                return cloudCookie == null ? null : fetchHome(base);
            }
            if (!statusLine.contains(" 200")) {
                android.util.Log.w("CludeDSH-proxy", "fetchHome " + path + " -> " + statusLine + " (not 200, no redirect followed)");
                return null;
            }
            String html = new String(raw, bodyAt, raw.length - bodyAt, "UTF-8");
            android.util.Log.d("CludeDSH-proxy", "fetchHome ok, raw=" + raw.length + " html=" + html.length()
                    + " headEmpty=" + html.contains("<head></head>"));
            if (assets != null) html = assets.postProcess(html);
            return html;
        } catch (Exception e) {
            android.util.Log.e("CludeDSH-proxy", "fetchHome failed: " + e);
            return null;
        } finally {
            try { if (s != null) s.close(); } catch (Exception ignored) { }
        }
    }

    /**
     * 普通请求转发 —— 用 SSLSocket 手写 HTTP。
     *
     * 不能用 HttpURLConnection：它会无视手动设置的 Cookie 头，导致 cookie 发不出去、
     * DSH 一律 401（实测 GATE 侧 has_cookie=False）。
     */
    private void forward(String method, String target, Map<String, String> headers,
                         InputStream clientIn, OutputStream clientOut) {
        javax.net.ssl.SSLSocket s = null;
        try {
            URL u = new URL(upstreamBase + target);
            int uPort = u.getPort() > 0 ? u.getPort() : 443;
            javax.net.ssl.SSLSocketFactory sf =
                    (javax.net.ssl.SSLSocketFactory) javax.net.ssl.SSLSocketFactory.getDefault();
            s = (javax.net.ssl.SSLSocket) sf.createSocket(u.getHost(), uPort);
            try { javax.net.ssl.SSLParameters p = s.getSSLParameters(); p.getClass().getMethod("setApplicationProtocols", String[].class).invoke(p, (Object)new String[]{"http/1.1"}); s.setSSLParameters(p); } catch (Throwable t) { android.util.Log.w("CludeDSH-proxy", "ALPN pin failed: " + t); }
            s.setSoTimeout(60000);
            s.startHandshake();

            // 请求体（POST/PUT）
            byte[] body = null;
            String cl = headers.get("content-length");
            if (cl != null) {
                try {
                    int len = Integer.parseInt(cl.trim());
                    if (len > 0 && len <= 32 * 1024 * 1024) {
                        body = new byte[len];
                        int off = 0;
                        while (off < len) {
                            int n = clientIn.read(body, off, len - off);
                            if (n < 0) break;
                            off += n;
                        }
                    }
                } catch (Exception ignored) { }
            }

            StringBuilder req = new StringBuilder();
            req.append(method).append(' ').append(target).append(" HTTP/1.1\r\n");
            req.append("Host: ").append(u.getHost()).append("\r\n");
            // ClawsGO 的中转会把 Cookie 头剥掉（实测 gate 收到 has_cookie=False），
            // 所以改用自定义头 X-DSH-Cookie 传，由 gate 还原成 Cookie。
            if (cloudCookie != null) { req.append("X-DSH-Cookie: ").append(cloudCookie).append("\r\n"); req.append("Cookie: ").append(cloudCookie).append("\r\n"); }
            String acc = headers.get("accept");
            req.append("Accept: ").append(acc != null ? acc : "*/*").append("\r\n");
            String ctype = headers.get("content-type");
            if (ctype != null) req.append("Content-Type: ").append(ctype).append("\r\n");
            if (body != null) req.append("Content-Length: ").append(body.length).append("\r\n");
            req.append("Accept-Encoding: identity\r\n");
            req.append("Connection: close\r\n\r\n");

            OutputStream so = s.getOutputStream();
            android.util.Log.d("CludeDSH-proxy", "REQ-> " + req.toString().split("\r\n")[0]
                    + " | cookie=" + (req.indexOf("Cookie: ") >= 0 ? "INCLUDED" : "MISSING"));
            so.write(req.toString().getBytes("UTF-8"));
            if (body != null && body.length > 0) so.write(body);
            so.flush();

            // 原样把上游响应（头 + body）转给客户端
            InputStream si = s.getInputStream();
            byte[] buf = new byte[8192];
            int n;
            int total = 0;
            byte[] first = null;
            while ((n = si.read(buf)) > 0) {
                if (first == null) {
                    int take = Math.min(n, 120);
                    first = new byte[take];
                    System.arraycopy(buf, 0, first, 0, take);
                }
                clientOut.write(buf, 0, n);
                clientOut.flush();
                total += n;
            }
            if (first != null && total < 600) {
                String head = new String(first, "UTF-8");
                android.util.Log.w("CludeDSH-proxy", "forward " + target + " -> " + total + "B: "
                        + head.replace("\r\n", " | "));
            }
        } catch (Exception e) {
            android.util.Log.e("CludeDSH-proxy", "forward failed " + target + ": " + e);
        } finally {
            try { if (s != null) s.close(); } catch (Exception ignored) { }
        }
    }

    /**
     * WebSocket 隧道：客户端 → 本地 → 云端，裸字节双向转发。
     */
    private void tunnelWebSocket(String target, Map<String, String> headers,
                                 InputStream clientIn, OutputStream clientOut) {
        javax.net.ssl.SSLSocket upstream = null;
        try {
            URL u = new URL(upstreamBase + target);
            int uPort = u.getPort() > 0 ? u.getPort() : 443;
            javax.net.ssl.SSLSocketFactory f =
                    (javax.net.ssl.SSLSocketFactory) javax.net.ssl.SSLSocketFactory.getDefault();
            upstream = (javax.net.ssl.SSLSocket) f.createSocket(u.getHost(), uPort);
            try { javax.net.ssl.SSLParameters p = upstream.getSSLParameters(); p.getClass().getMethod("setApplicationProtocols", String[].class).invoke(p, (Object)new String[]{"http/1.1"}); upstream.setSSLParameters(p); } catch (Throwable t) { android.util.Log.w("CludeDSH-proxy", "ALPN pin failed: " + t); }
            upstream.setSoTimeout(0);
            upstream.startHandshake();

            StringBuilder hs = new StringBuilder();
            hs.append("GET ").append(target).append(" HTTP/1.1\r\n");
            hs.append("Host: ").append(u.getHost()).append("\r\n");
            hs.append("Upgrade: websocket\r\n");
            hs.append("Connection: Upgrade\r\n");
            String key = headers.get("sec-websocket-key");
            if (key != null) hs.append("Sec-WebSocket-Key: ").append(key).append("\r\n");
            String ver = headers.get("sec-websocket-version");
            hs.append("Sec-WebSocket-Version: ").append(ver == null ? "13" : ver).append("\r\n");
            String proto = headers.get("sec-websocket-protocol");
            if (proto != null) hs.append("Sec-WebSocket-Protocol: ").append(proto).append("\r\n");
            if (cloudCookie != null) hs.append("Cookie: ").append(cloudCookie).append("\r\n");
            hs.append("\r\n");

            OutputStream upOut = upstream.getOutputStream();
            upOut.write(hs.toString().getBytes("UTF-8"));
            upOut.flush();

            InputStream upIn = upstream.getInputStream();
            // 读到完整头部（\r\n\r\n）再转给客户端，否则 TCP 分包会给出残缺的 101
            ByteArrayOutputStream headBuf = new ByteArrayOutputStream();
            int b, tail = 0;
            while ((b = upIn.read()) != -1) {
                headBuf.write(b);
                if (b == '\n' && tail == 3) break;
                if ((b == '\r' && (tail == 0 || tail == 2)) || (b == '\n' && (tail == 1 || tail == 3))) tail++;
                else tail = 0;
            }
            byte[] head = headBuf.toByteArray();
            if (head.length == 0) {
                android.util.Log.w("CludeDSH-proxy", "ws upstream closed immediately");
                return;
            }
            clientOut.write(head);
            clientOut.flush();
            android.util.Log.d("CludeDSH-proxy", "ws handshake: " + new String(head, "UTF-8").split("\r\n")[0]);

            final InputStream fin = upIn;
            Thread back = new Thread(() -> pump(fin, clientOut), "ws-down");
            back.setDaemon(true);
            back.start();

            pump(clientIn, upOut);   // 阻塞到客户端断开
        } catch (Exception e) {
            android.util.Log.e("CludeDSH-proxy", "ws tunnel failed " + target + ": " + e);
        } finally {
            try { if (upstream != null) upstream.close(); } catch (Exception ignored) { }
        }
    }

    private static void pump(InputStream in, OutputStream out) {
        byte[] buf = new byte[8192];
        try {
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                out.flush();
            }
        } catch (Exception ignored) { }
    }

    // ------------------------------------------------------------ 工具

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') b.write(c);
        }
        if (c == -1 && b.size() == 0) return null;
        return new String(b.toByteArray(), "UTF-8");
    }

    private static void writeResponse(OutputStream out, int code, String mime, byte[] body)
            throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(" ").append(reason(code)).append("\r\n");
        sb.append("Content-Type: ").append(mime).append("\r\n");
        sb.append("Content-Length: ").append(body.length).append("\r\n");
        sb.append("Cache-Control: no-cache\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes("UTF-8"));
        out.write(body);
        out.flush();
    }

    private static String reason(int code) {
        switch (code) {
            case 200: return "OK";
            case 204: return "No Content";
            case 301: return "Moved Permanently";
            case 302: return "Found";
            case 303: return "See Other";
            case 304: return "Not Modified";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 500: return "Internal Server Error";
            case 502: return "Bad Gateway";
            default: return "OK";
        }
    }

    private static String mimeOf(String name) {
        if (name.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (name.endsWith(".css")) return "text/css; charset=utf-8";
        if (name.endsWith(".html")) return "text/html; charset=utf-8";
        if (name.endsWith(".json")) return "application/json";
        if (name.endsWith(".svg")) return "image/svg+xml";
        if (name.endsWith(".woff2")) return "font/woff2";
        if (name.endsWith(".woff")) return "font/woff";
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".wasm")) return "application/wasm";
        return "application/octet-stream";
    }
}




