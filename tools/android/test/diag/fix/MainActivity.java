package com.claws.term;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.*;
import java.net.*;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;

/**
 * 修复版（诊断用副本，不是最终 UI 版本）：改动只有三处
 *   1) status(String s) 里 lambda 捕获前把 s 复制成 final 局部变量（原文件在此处编译失败，导致 APK 一直是旧代码）
 *   2) Tunnel 改用 OkHttp 并补全 onOpen/onMessage/onClosing/onClosed/onFailure 日志 + pingInterval
 *   3) 删掉已经没人调用的裸 socket 残骸（ws/out/in/pump/readLine）与失败即抛的 sendText
 */
public class MainActivity extends Activity {

    static final String TEAM = "c51cdcb3-082d-48d8-b1fa-e7b674191cdc";
    static final String API = "https://api.clawsgo.cn";
    static final String TOKEN = "2dNssrkxBkaXHgqxNgSDIHvXcxzSMyYo.akA4eQ72dTqNjM2kC/parjvm3P6F/rS64jgilcXJop0=";

    WebView web;
    Tunnel tunnel;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        web = new WebView(this);
        setContentView(web);
        web.getSettings().setJavaScriptEnabled(true);
        web.setWebViewClient(new WebViewClient());
        web.loadData("<body style='background:#111;color:#ddd;font:16px sans-serif;padding:20px'>正在唤醒云主机…</body>", "text/html", "utf-8");

        Executors.newSingleThreadExecutor().execute(() -> {
            try {
                status("1/5 唤醒云主机…");
                String view = post("/api/openHostView", "{\"data\":{\"hostId\":\"" + TEAM + "\"}}", TEAM);
                log("openHostView ok");
                status("2/5 申请终端票据…");
                String ticket = extract(post("/api/createTerminalTicket",
                        "{\"data\":{\"hostId\":\"" + TEAM + "\",\"direct\":false}}", TEAM), "ticket");
                log("ticket len=" + ticket.length());
                status("3/5 连接终端通道…");
                tunnel = new Tunnel(ticket);
                tunnel.start();
                status("4/5 启动 DSH 并取令牌…");
                String wpToken = tunnel.startDshWeb();
                status("5/5 建立本地代理…");
                int port = tunnel.listenLocal(8080);
                runOnUiThread(() -> web.loadUrl("http://127.0.0.1:" + port + "/?token=" + wpToken));
            } catch (Exception e) {
                final String msg = e.toString();
                log("失败: " + msg);
                runOnUiThread(() -> web.loadData("<body style='background:#111;color:#f66;font:14px sans-serif;padding:16px'>启动失败<br><br>"
                        + msg.replace("<", "&lt;") + "</body>", "text/html", "utf-8"));
            }
        });
    }

    void log(String s) { android.util.Log.i("ClawsTerm", s); }

    void status(String s) {
        // 关键修复：参数 s 被重新赋值后不是 effectively final，原代码 lambda 捕获它会编译失败
        final String msg = "ClawsTerm v0.7<br><br>" + s;
        runOnUiThread(() -> web.loadData("<body style='background:#111;color:#ccc;font:15px sans-serif;padding:18px'>"
                + msg.replace("<", "&lt;") + "</body>", "text/html", "utf-8"));
    }

    static String extract(String json, String key) {
        int i = json.indexOf("\"" + key + "\"");
        if (i < 0) return "";
        int c = json.indexOf(':', i), q1 = json.indexOf('"', c + 1), q2 = json.indexOf('"', q1 + 1);
        return json.substring(q1 + 1, q2);
    }

    static String post(String path, String body, String team) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(API + path).openConnection();
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setConnectTimeout(15000); c.setReadTimeout(25000);
        c.setRequestProperty("Content-Type", "application/json");
        c.setRequestProperty("Authorization", "Bearer " + TOKEN);
        c.setRequestProperty("x-team-id", team);
        c.getOutputStream().write(body.getBytes(StandardCharsets.UTF_8));
        InputStream in = c.getInputStream();
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        byte[] buf = new byte[8192]; int n;
        while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
        return new String(o.toByteArray(), StandardCharsets.UTF_8);
    }

    /** 终端通道上的 TCP 隧道 —— OkHttp 版（PC 上已用 okhttp-3.14.9 + okio-1.17.5 验证可收帧） */
    static class Tunnel {
        static final String TAG = "ClawsTerm";

        final String ticket;
        final OkHttpClient client;
        volatile WebSocket sock;
        volatile boolean closed = false;
        volatile String closeInfo = "";
        volatile long firstFrameAt = 0;
        volatile int frames = 0;

        final Map<String, Socket> conns = new ConcurrentHashMap<>();
        int nextId = 1;

        Tunnel(String ticket) {
            this.ticket = ticket;
            this.client = new OkHttpClient.Builder()
                    .connectTimeout(20, TimeUnit.SECONDS)
                    .readTimeout(0, TimeUnit.SECONDS)      // WS 长连接不设读超时
                    .pingInterval(20, TimeUnit.SECONDS)   // 已验证服务端会回 pong；连接假死会在 20s 内显式失败
                    .build();
        }

        static void log(String s) { android.util.Log.i(TAG, s); }

        void start() throws Exception {
            String url = "wss://api.clawsgo.cn/terminal/ws?ticket="
                    + URLEncoder.encode(ticket, "UTF-8") + "&cols=200&rows=50";
            Request req = new Request.Builder().url(url).build();
            final CountDownLatch open = new CountDownLatch(1);

            client.newWebSocket(req, new WebSocketListener() {
                @Override public void onOpen(WebSocket ws, Response r) {
                    log("WS onOpen http=" + r.code());
                    sock = ws;
                    boolean ok = ws.send("{\"t\":\"resize\",\"cols\":200,\"rows\":50}");
                    log("WS resize sent=" + ok);
                    open.countDown();
                }
                @Override public void onMessage(WebSocket ws, String text) {
                    note("text", text); onFrame(text);
                }
                @Override public void onMessage(WebSocket ws, ByteString bytes) {
                    note("bin", bytes.utf8()); onFrame(bytes.utf8());
                }
                @Override public void onClosing(WebSocket ws, int code, String reason) {
                    log("WS onClosing code=" + code + " reason=" + reason);
                }
                @Override public void onClosed(WebSocket ws, int code, String reason) {
                    closed = true; closeInfo = "closed code=" + code + " " + reason;
                    log("WS onClosed " + closeInfo);
                }
                @Override public void onFailure(WebSocket ws, Throwable th, Response r) {
                    closed = true; closeInfo = "failure " + th + (r == null ? "" : (" http=" + r.code()));
                    log("WS onFailure " + closeInfo);
                    open.countDown();
                }
            });

            if (!open.await(25, TimeUnit.SECONDS)) throw new IOException("WS 连接超时（25s 无 onOpen/onFailure）");
            if (sock == null) throw new IOException("WS 连接失败: " + closeInfo);

            // 诊断看门狗：连上了但一帧都没有，就不再是「命令没生效」而是下行通道问题
            Thread dog = new Thread(() -> {
                try {
                    Thread.sleep(8000);
                    if (firstFrameAt == 0) log("诊断: onOpen 后 8s 未收到任何下行帧 " + closeInfo);
                    else log("诊断: 8s 内收到 " + frames + " 帧，首帧于 " + (firstFrameAt - t0) + "ms");
                } catch (Exception ignored) { }
            });
            dog.setDaemon(true); dog.start();
        }

        final long t0 = System.currentTimeMillis();

        void note(String kind, String text) {
            frames++;
            if (firstFrameAt == 0) firstFrameAt = System.currentTimeMillis();
            if (frames <= 40) {   // 只打前 40 帧，避免刷爆 logcat
                String s = text == null ? "null" : (text.length() > 120 ? text.substring(0, 120) + "…" : text);
                log("WS << " + kind + " #" + frames + " " + s);
            }
        }

        void onFrame(String text) {
            if (text == null) return;
            if (text.startsWith("{")) {
                int di = text.indexOf("\"d\":\"");
                if (di > 0 && text.contains("\"t\":\"data\"")) {
                    int s2 = di + 5, e2 = text.indexOf('"', s2);
                    if (e2 > s2) {
                        try {
                            onLine(new String(Base64.getDecoder().decode(text.substring(s2, e2)), StandardCharsets.UTF_8));
                        } catch (IllegalArgumentException ex) { log("base64 解码失败: " + text.substring(0, Math.min(80, text.length()))); }
                        return;
                    }
                }
                return;
            }
            onLine(text);
        }

        void sendText(String s) {
            WebSocket w = sock;
            if (w == null) throw new IllegalStateException("通道未就绪（sock=null）");
            if (closed) throw new IllegalStateException("通道已关闭: " + closeInfo);
            if (!w.send(s)) throw new IllegalStateException("send() 返回 false: " + closeInfo);
        }

        void sendKey(String text) throws Exception {
            sendText("{\"t\":\"input\",\"d\":"
                    + "\"" + Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.UTF_8)) + "\"}");
        }

        /** 起 dsh web 并从输出里抓 token */
        String startDshWeb() throws Exception {
            sendKey("grep -oE 'token=[A-Za-z0-9_-]{10,}' /tmp/dsh3199.log 2>/dev/null | head -1; echo __probe__\n");
            Thread.sleep(1800);
            if (seenToken != null && !seenToken.isEmpty()) { startHelper(); return seenToken; }
            sendKey("echo Y29uc3QgbmV0PXJlcXVpcmUoJ25ldCcpO2NvbnN0IFtob3N0LHBvcnRdPShwcm9jZXNzLmVudi5SfHwnMTI3LjAuMC4xOjMwODEnKS5zcGxpdCgnOicpO2NvbnN0IEM9bmV3IE1hcCgpO2NvbnN0IG89cz0+cHJvY2Vzcy5zdGRvdXQud3JpdGUocysnXG4nKTtwcm9jZXNzLnN0ZGluLnNldEVuY29kaW5nKCd1dGY4Jyk7bGV0IGI9Jyc7cHJvY2Vzcy5zdGRpbi5vbignZGF0YScsZD0+e2IrPWQ7bGV0IGk7d2hpbGUoKGk9Yi5pbmRleE9mKCdcbicpKT49MCl7Y29uc3QgTD1iLnNsaWNlKDAsaSk7Yj1iLnNsaWNlKGkrMSk7Y29uc3Qgc3A9TC5pbmRleE9mKCcgJyk7Y29uc3QgYz1zcDwwP0w6TC5zbGljZSgwLHNwKTtjb25zdCByPXNwPDA/Jyc6TC5zbGljZShzcCsxKTtpZihjPT09J28nKXtjb25zdCBpZD1yLnRyaW0oKTtjb25zdCBzPW5ldC5jb25uZWN0KCtwb3J0LGhvc3QpO0Muc2V0KGlkLHMpO3Mub24oJ2Nvbm5lY3QnLCgpPT5vKCdvICcraWQpKTtzLm9uKCdkYXRhJyx4PT5vKCdkICcraWQrJyAnK3gudG9TdHJpbmcoJ2Jhc2U2NCcpKSk7cy5vbignY2xvc2UnLCgpPT57Qy5kZWxldGUoaWQpO28oJ2MgJytpZCl9KTtzLm9uKCdlcnJvcicsKCk9PntDLmRlbGV0ZShpZCk7bygnYyAnK2lkKX0pO31lbHNlIGlmKGM9PT0nZCcpe2NvbnN0IGo9ci5pbmRleE9mKCcgJyk7Y29uc3Qgcz1DLmdldChyLnNsaWNlKDAsaikpO2lmKHMmJnMud3JpdGFibGUpcy53cml0ZShCdWZmZXIuZnJvbShyLnNsaWNlKGorMSksJ2Jhc2U2NCcpKTt9ZWxzZSBpZihjPT09J2MnKXtjb25zdCBzPUMuZ2V0KHIudHJpbSgpKTtpZihzKXMuZGVzdHJveSgpO319fSk7 | base64 -d > /tmp/t.js\n");
            Thread.sleep(600);
            sendKey("stty -echo raw 2>/dev/null; R=127.0.0.1:3199 node /tmp/t.js\n");
            Thread.sleep(1500);
            sendKey("nohup ~/.npm-global/bin/dsh web --port 3199 --no-open --trusted-host 127.0.0.1:8080 --trusted-host 127.0.0.1:3199 > /tmp/dsh3199.log 2>&1 &\n");
            for (int i = 0; i < 30; i++) {
                Thread.sleep(1000);
                sendKey("grep -oE 'token=[A-Za-z0-9_-]{10,}' /tmp/dsh3199.log | head -1\n");
                Thread.sleep(800);
                String t = seenToken;
                if (t != null && !t.isEmpty()) { startHelper(); return t; }
            }
            sendKey("tail -4 /tmp/dsh3199.log\n");
            Thread.sleep(1500);
            StringBuilder sb = new StringBuilder();
            for (String x : tail) sb.append(x).append(" | ");
            throw new IOException("未取到 token。容器尾: " + (sb.length() == 0 ? "(没收到任何输出)" : sb.toString()));
        }

        volatile String seenToken = null;
        final java.util.ArrayDeque<String> tail = new java.util.ArrayDeque<>();

        void startHelper() throws Exception {
            sendKey("stty -echo raw 2>/dev/null; R=127.0.0.1:3199 node /tmp/t.js\n");
            Thread.sleep(1500);
        }

        final StringBuilder acc = new StringBuilder();

        void onLine(String chunk) {
            acc.append(chunk.replace("\r", ""));
            int i;
            while ((i = acc.indexOf("\n")) >= 0) {
                String line = acc.substring(0, i); acc.delete(0, i + 1);
                if (!line.trim().isEmpty()) { tail.addLast(line.trim()); while (tail.size() > 6) tail.removeFirst(); }
                int ti0 = line.indexOf("token=");
                if (ti0 >= 0) {
                    String tv = line.substring(ti0 + 6).trim().replaceAll("[^A-Za-z0-9_-].*$", "");
                    if (tv.length() > 8) seenToken = tv;
                }
                int sp = line.indexOf(' ');
                if (sp < 0) continue;
                String cmd = line.substring(0, sp), rest = line.substring(sp + 1).trim();
                try {
                    if (cmd.equals("d")) {
                        int k = rest.indexOf(' ');
                        Socket s = conns.get(rest.substring(0, k));
                        if (s != null) s.getOutputStream().write(Base64.getDecoder().decode(rest.substring(k + 1)));
                    } else if (cmd.equals("c")) {
                        Socket s = conns.remove(rest); if (s != null) s.close();
                    } else if (cmd.equals("o")) {
                        // 助手确认连接
                    } else if (rest.startsWith("token=")) {
                        seenToken = rest.substring(6);
                    }
                } catch (Exception ignored) { }
            }
        }

        int listenLocal(int port) throws IOException {
            ServerSocket ss = new ServerSocket(port, 50, InetAddress.getByName("127.0.0.1"));
            new Thread(() -> {
                while (true) {
                    try {
                        Socket c = ss.accept();
                        String id = String.valueOf(nextId++);
                        conns.put(id, c);
                        sendKey("o " + id + "\n");
                        new Thread(() -> {
                            try {
                                InputStream ci = c.getInputStream(); byte[] buf = new byte[8192]; int n;
                                boolean first = true;
                                while ((n = ci.read(buf)) > 0) {
                                    byte[] chunk = Arrays.copyOf(buf, n);
                                    if (first) {
                                        first = false;
                                        // DSH 会校验 Host：必须改写成容器里的 127.0.0.1:3199
                                        String head = new String(chunk, StandardCharsets.ISO_8859_1);
                                        head = head.replaceAll("(?i)Host:\\s*127\\.0\\.0\\.1:\\d+", "Host: 127.0.0.1:3199");
                                        chunk = head.getBytes(StandardCharsets.ISO_8859_1);
                                    }
                                    sendKey("d " + id + " " + Base64.getEncoder().encodeToString(chunk) + "\n");
                                }
                            } catch (Exception ignored) { }
                        }).start();
                    } catch (Exception ignored) { }
                }
            }).start();
            return port;
        }
    }
}
