import javax.net.ssl.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

/**
 * 1:1 复刻 APK 里那份「陈旧」Tunnel（裸 TLS + 手写 WS 帧）的 start()+pump()，
 * 只做一件事：证明这套 Java 代码在 PC 上能不能收到服务器数据。
 * 用法: java RawProbe <ticket>
 */
public class RawProbe {
    static Socket ws; static OutputStream out; static InputStream in;
    static final StringBuilder acc = new StringBuilder();

    public static void main(String[] a) throws Exception {
        String ticket = a[0];
        String host = "api.clawsgo.cn";
        ws = SSLSocketFactory.getDefault().createSocket(host, 443);
        ((SSLSocket) ws).startHandshake();
        String req = "GET /terminal/ws?ticket=" + URLEncoder.encode(ticket, "UTF-8") + "&cols=200&rows=50 HTTP/1.1\r\n"
                + "Host: " + host + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                + "Sec-WebSocket-Key: " + Base64.getEncoder().encodeToString("clawsterm1234567".getBytes()) + "\r\n"
                + "Sec-WebSocket-Version: 13\r\n\r\n";
        out = ws.getOutputStream();
        out.write(req.getBytes(StandardCharsets.UTF_8)); out.flush();
        in = ws.getInputStream();
        String status = readLine();
        while (!readLine().isEmpty()) { }
        System.out.println("[握手] " + status);
        if (!status.contains("101")) throw new IOException("握手失败: " + status);
        final long t0 = System.currentTimeMillis();
        Thread pump = new Thread(() -> {
            try {
                while (true) {
                    int b0 = in.read(); if (b0 < 0) { System.out.println("[pump] EOF"); break; }
                    int l = in.read(); if (l < 0) { System.out.println("[pump] EOF2"); break; }
                    long n = l & 0x7F; boolean masked = (l & 0x80) != 0;
                    if (n == 126) n = (in.read() << 8) | in.read();
                    else if (n == 127) { n = 0; for (int i = 0; i < 8; i++) n = (n << 8) | in.read(); }
                    byte[] mk = new byte[4];
                    if (masked) mkRead(mk);
                    byte[] pay = new byte[(int) n]; int off = 0;
                    while (off < n) { int r = in.read(pay, off, (int) n - off); if (r < 0) break; off += r; }
                    if (masked) for (int i = 0; i < pay.length; i++) pay[i] ^= mk[i % 4];
                    System.out.println("[pump] opcode=" + (b0 & 0x0F) + " len=" + n + " t=" + (System.currentTimeMillis() - t0) + "ms");
                    if ((b0 & 0x0F) != 1) continue;
                    String fr = new String(pay, StandardCharsets.UTF_8);
                    if (!fr.startsWith("{")) { onLine(fr); continue; }
                    int di = fr.indexOf("\"d\":\"");
                    if (di > 0 && fr.contains("\"t\":\"data\"")) {
                        int s = di + 5, e = fr.indexOf('"', s);
                        if (e > s) onLine(new String(Base64.getDecoder().decode(fr.substring(s, e)), StandardCharsets.UTF_8));
                    }
                }
            } catch (Throwable t) { System.out.println("[pump] 异常退出: " + t); }
        });
        pump.start();
        Thread.sleep(2500);
        sendText("{\"t\":\"input\",\"d\":\"" + Base64.getEncoder().encodeToString("echo RAW_$((6*7))\n".getBytes(StandardCharsets.UTF_8)) + "\"}");
        Thread.sleep(3000);
        System.out.println("=== 收到行数=" + lines + " ===");
        System.exit(0);
    }

    static void mkRead(byte[] mk) throws IOException { int off = 0; while (off < 4) { int r = in.read(mk, off, 4 - off); if (r < 0) break; off += r; } }

    static int lines = 0;

    static void onLine(String chunk) {
        acc.append(chunk.replace("\r", "")); int i;
        while ((i = acc.indexOf("\n")) >= 0) {
            String line = acc.substring(0, i); acc.delete(0, i + 1); lines++;
            System.out.println("[line] " + line);
        }
        if (acc.length() > 0 && acc.indexOf("\n") < 0) { /* 无换行的提示符 */ }
        String tail = acc.toString();
        if (tail.contains("RAW_42")) System.out.println("[命中] 提示符里包含 RAW_42");
    }

    static String readLine() throws IOException {
        StringBuilder sb = new StringBuilder(); int c;
        while ((c = in.read()) > 0) { if (c == '\n') break; if (c != '\r') sb.append((char) c); }
        return sb.toString();
    }

    static void sendText(String s) throws IOException {
        byte[] p = s.getBytes(StandardCharsets.UTF_8);
        ByteArrayOutputStream f = new ByteArrayOutputStream();
        f.write(0x81);
        if (p.length < 126) f.write(0x80 | p.length);
        else { f.write(0x80 | 126); f.write((p.length >> 8) & 255); f.write(p.length & 255); }
        byte[] m = {1, 2, 3, 4};
        f.write(m);
        for (int i = 0; i < p.length; i++) f.write(p[i] ^ m[i % 4]);
        synchronized (RawProbe.class) { out.write(f.toByteArray()); out.flush(); }
        System.out.println("[发送] " + p.length + "B " + s.substring(0, Math.min(50, s.length())));
    }
}
