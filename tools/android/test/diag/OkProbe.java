import okhttp3.*;
import okio.ByteString;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;

/**
 * 用与 APK 完全相同的 okhttp-3.14.9 + okio-1.17.5 在 PC 上复现 Tunnel.start()。
 * 用法: java -cp "<okhttp>;<okio>;." OkProbe <clawsgo_token> [variant]
 */
public class OkProbe {
    static final String TEAM = "c51cdcb3-082d-48d8-b1fa-e7b674191cdc";
    static final String API = "https://api.clawsgo.cn";
    static volatile OkHttpClient client;

    public static void main(String[] a) throws Exception {
        String token = a[0];
        String variant = a.length > 1 ? a[1] : "exact";
        String ticket = ticket(token);
        System.out.println("[ticket len=" + ticket.length() + "] variant=" + variant);

        OkHttpClient.Builder b = new OkHttpClient.Builder();
        if (variant.equals("exact")) {
            b.connectTimeout(20, TimeUnit.SECONDS).readTimeout(0, TimeUnit.SECONDS);
        }
        Request.Builder rb = new Request.Builder()
                .url("wss://api.clawsgo.cn/terminal/ws?ticket=" + java.net.URLEncoder.encode(ticket, "UTF-8") + "&cols=200&rows=50");
        if (variant.equals("headers")) {
            rb.header("Origin", "https://api.clawsgo.cn").header("User-Agent", "Mozilla/5.0 ClawsTerm");
        }
        Request req = rb.build();
        client = b.build();
        final CountDownLatch open = new CountDownLatch(1);
        final boolean[] got = {false};
        final long t0 = System.currentTimeMillis();
        WebSocket ws = client.newWebSocket(req, new WebSocketListener() {
            @Override public void onOpen(WebSocket w, Response r) {
                System.out.println("onOpen code=" + r.code() + " headers=" + r.headers());
                open.countDown();
            }
            @Override public void onMessage(WebSocket w, String text) {
                got[0] = true;
                System.out.println("onMessage(String) " + (System.currentTimeMillis() - t0) + "ms len=" + text.length() + " " + head(text));
            }
            @Override public void onMessage(WebSocket w, ByteString bytes) {
                got[0] = true;
                System.out.println("onMessage(ByteString) " + bytes.size() + "B");
            }
            @Override public void onClosing(WebSocket w, int code, String reason) {
                System.out.println("onClosing code=" + code + " reason=" + reason);
            }
            @Override public void onClosed(WebSocket w, int code, String reason) {
                System.out.println("onClosed code=" + code + " reason=" + reason);
            }
            @Override public void onFailure(WebSocket w, Throwable t, Response r) {
                System.out.println("onFailure: " + t + (r == null ? "" : " response=" + r.code()));
                t.printStackTrace(System.out);
                open.countDown();
            }
        });
        if (!open.await(25, TimeUnit.SECONDS)) { System.out.println("连接超时"); System.exit(2); }
        Thread.sleep(300);
        System.out.println("send resize -> " + ws.send("{\"t\":\"resize\",\"cols\":200,\"rows\":50}"));
        Thread.sleep(1500);
        System.out.println("send input  -> " + ws.send("{\"t\":\"input\",\"d\":\"" + b64("echo OKPROBE_$((6*7))\n") + "\"}"));
        Thread.sleep(6000);
        System.out.println("=== 收到消息? " + got[0] + " ===");
        ws.close(1000, null);
        System.exit(0);
    }

    static String head(String s) {
        String h = s.length() > 140 ? s.substring(0, 140) : s;
        return h.replace("\n", "\\n");
    }

    static String b64(String s) { return java.util.Base64.getEncoder().encodeToString(s.getBytes(StandardCharsets.UTF_8)); }

    static String ticket(String token) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(API + "/api/createTerminalTicket").openConnection();
        c.setRequestMethod("POST"); c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json");
        c.setRequestProperty("Authorization", "Bearer " + token);
        c.setRequestProperty("x-team-id", TEAM);
        c.getOutputStream().write(("{\"data\":{\"hostId\":\"" + TEAM + "\",\"direct\":false}}").getBytes(StandardCharsets.UTF_8));
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        InputStream in = c.getResponseCode() < 400 ? c.getInputStream() : c.getErrorStream();
        byte[] bb = new byte[8192]; int n;
        while (in != null && (n = in.read(bb)) > 0) o.write(bb, 0, n);
        String json = new String(o.toByteArray(), StandardCharsets.UTF_8);
        int i = json.indexOf("\"ticket\"");
        int c1 = json.indexOf(':', i), q1 = json.indexOf('"', c1 + 1), q2 = json.indexOf('"', q1 + 1);
        return json.substring(q1 + 1, q2);
    }
}
