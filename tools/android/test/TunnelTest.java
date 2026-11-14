import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;

/**
 * 无界面版 ClawsTerm：与 APK 里 Tunnel 类同一套逻辑，用 JDK 直接跑。
 * 用途：在不碰手机的情况下验证「取票 → WS → 起 dsh web → 抓 token → 本地代理」。
 *
 * 用法: java TunnelTest <clawsgo_token>
 */
public class TunnelTest {
    static final String TEAM = "c51cdcb3-082d-48d8-b1fa-e7b674191cdc";
    static final String API = "https://api.clawsgo.cn";
    static String TOKEN;

    public static void main(String[] a) throws Exception {
        TOKEN = a.length > 0 ? a[0] : System.getenv("CLAWS_TOKEN");
        if (TOKEN == null) { System.out.println("缺 token"); return; }

        System.out.println("1) openHostView");
        String view = post("/api/openHostView", "{\"data\":{\"hostId\":\"" + TEAM + "\"}}");
        System.out.println("   " + view.substring(0, Math.min(120, view.length())));

        System.out.println("2) createTerminalTicket");
        String ticket = extract(post("/api/createTerminalTicket",
                "{\"data\":{\"hostId\":\"" + TEAM + "\",\"direct\":false}}"), "ticket");
        System.out.println("   ticket len=" + ticket.length());

        Tunnel t = new Tunnel(ticket);
        t.start();
        System.out.println("3) WS 已连接");

        System.out.println("4) 起 dsh web 并抓 token");
        String dshToken = t.startDshWeb();
        System.out.println("   dsh token = " + dshToken);

        int port = 18080;
        t.listenLocal(port);
        System.out.println("5) 本地代理 127.0.0.1:" + port);

        Thread.sleep(1500);
        String url = "http://127.0.0.1:" + port + "/?token=" + dshToken;
        System.out.println("6) 请求 " + url);
        Socket s = new Socket("127.0.0.1", port);
        s.getOutputStream().write(("GET /?token=" + dshToken + " HTTP/1.1\r\nHost: 127.0.0.1:3081\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.UTF_8));
        s.getOutputStream().flush();
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        InputStream in = s.getInputStream(); byte[] b = new byte[8192]; int n;
        while ((n = in.read(b)) > 0) o.write(b, 0, n);
        String body = new String(o.toByteArray(), StandardCharsets.UTF_8);
        System.out.println("   first line: " + body.substring(0, Math.min(40, body.length())).replace("\r", " "));
        int ti = body.indexOf("<title>");
        if (ti >= 0) System.out.println("   title: " + body.substring(ti + 7, body.indexOf("</title>", ti)));        System.exit(0);
    }

    static String extract(String json, String key) {
        int i = json.indexOf("\"" + key + "\"");
        int c = json.indexOf(':', i), q1 = json.indexOf('"', c + 1), q2 = json.indexOf('"', q1 + 1);
        return json.substring(q1 + 1, q2);
    }

    static String post(String path, String body) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(API + path).openConnection();
        c.setRequestMethod("POST"); c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json");
        c.setRequestProperty("Authorization", "Bearer " + TOKEN);
        c.setRequestProperty("x-team-id", TEAM);
        c.getOutputStream().write(body.getBytes(StandardCharsets.UTF_8));
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        InputStream in = c.getResponseCode() < 400 ? c.getInputStream() : c.getErrorStream();
        byte[] b = new byte[8192]; int n;
        while (in != null && (n = in.read(b)) > 0) o.write(b, 0, n);
        return new String(o.toByteArray(), StandardCharsets.UTF_8);
    }

    static class Tunnel {
        final String ticket;
        Socket ws; OutputStream out; InputStream in;
        final Map<String, Socket> conns = new ConcurrentHashMap<>();
        int nextId = 1;
        final Object lock = new Object();
        volatile String seenToken = null;

        Tunnel(String t) { ticket = t; }

        void start() throws Exception {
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
            System.out.println("   " + status);
            if (!status.contains("101")) throw new IOException("握手失败 " + status);
            new Thread(this::pump).start();
        }

        String readLine() throws IOException {
            StringBuilder sb = new StringBuilder(); int c;
            while ((c = in.read()) > 0) { if (c == '\n') break; if (c != '\r') sb.append((char) c); }
            return sb.toString();
        }

        void sendText(String s) throws IOException {
            byte[] p = s.getBytes(StandardCharsets.UTF_8);
            ByteArrayOutputStream f = new ByteArrayOutputStream();
            f.write(0x81);
            if (p.length < 126) f.write(0x80 | p.length);
            else { f.write(0x80 | 126); f.write((p.length >> 8) & 255); f.write(p.length & 255); }
            byte[] m = {1, 2, 3, 4};
            f.write(m);
            for (int i = 0; i < p.length; i++) f.write(p[i] ^ m[i % 4]);
            synchronized (lock) { out.write(f.toByteArray()); out.flush(); }
        }

        void sendKey(String t) throws Exception {
            sendText("{\"t\":\"input\",\"d\":\"" + Base64.getEncoder().encodeToString(t.getBytes(StandardCharsets.UTF_8)) + "\"}");
        }

        String startDshWeb() throws Exception {
            String helper = Helpers.HELPER_JS;
            sendKey("echo " + Base64.getEncoder().encodeToString(helper.getBytes(StandardCharsets.UTF_8)) + " | base64 -d > /tmp/t.js\n");
            Thread.sleep(800);
            sendKey("grep -oE 'token=[A-Za-z0-9_-]{10,}' /tmp/dsh3081.log 2>/dev/null | head -1\n");
            Thread.sleep(1500);
            if (seenToken != null) { startHelper(); return seenToken; }
            sendKey("nohup ~/.npm-global/bin/dsh web --port 3081 --no-open > /tmp/dsh3081.log 2>&1 &\n");
            for (int i = 0; i < 40; i++) {
                Thread.sleep(1000);
                sendKey("grep -oE 'token=[A-Za-z0-9_-]{10,}' /tmp/dsh3081.log | head -1\n");
                Thread.sleep(700);
                if (seenToken != null) { startHelper(); return seenToken; }
            }
            throw new IOException("未取到 token");
        }

        void startHelper() throws Exception {
            sendKey("stty -echo raw 2>/dev/null; R=127.0.0.1:3081 node /tmp/t.js\n");
            Thread.sleep(1200);
        }

        void pump() {
            try {
                while (true) {
                    int b0 = in.read(); if (b0 < 0) break;
                    int l = in.read(); if (l < 0) break;
                    long n = l & 0x7F; boolean masked = (l & 0x80) != 0;
                    if (n == 126) n = (in.read() << 8) | in.read();
                    else if (n == 127) { n = 0; for (int i = 0; i < 8; i++) n = (n << 8) | in.read(); }
                    byte[] mk = new byte[4];
                    if (masked) in.read(mk);
                    byte[] pay = new byte[(int) n]; int off = 0;
                    while (off < n) { int r = in.read(pay, off, (int) n - off); if (r < 0) break; off += r; }
                    if (masked) for (int i = 0; i < pay.length; i++) pay[i] ^= mk[i % 4];
                    if ((b0 & 0x0F) != 1) continue;
                    String fr = new String(pay, StandardCharsets.UTF_8);
                    if (!fr.startsWith("{")) { onLine(fr); continue; }
                    int di = fr.indexOf("\"d\":\"");
                    if (di > 0 && fr.contains("\"t\":\"data\"")) {
                        int s = di + 5, e = fr.indexOf('"', s);
                        if (e > s) onLine(new String(Base64.getDecoder().decode(fr.substring(s, e)), StandardCharsets.UTF_8));
                    }
                }
            } catch (Exception e) { }
        }

        final StringBuilder acc = new StringBuilder();

        void onLine(String chunk) {
            acc.append(chunk.replace("\r", ""));
            int i;
            while ((i = acc.indexOf("\n")) >= 0) {
                String line = acc.substring(0, i); acc.delete(0, i + 1);
                int ti = line.indexOf("token=");
                if (ti >= 0) {
                    String tv = line.substring(ti + 6).trim().replaceAll("[^A-Za-z0-9_-].*$", "");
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
                    }
                } catch (Exception e) { }
            }
        }

        void listenLocal(int port) throws IOException {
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
                                InputStream ci = c.getInputStream(); byte[] b = new byte[8192]; int n;
                                while ((n = ci.read(b)) > 0) sendKey("d " + id + " " + Base64.getEncoder().encodeToString(Arrays.copyOf(b, n)) + "\n");
                            } catch (Exception e) { }
                        }).start();
                    } catch (Exception e) { }
                }
            }).start();
        }
    }

    static class Helpers {
        static final String HELPER_JS = "const net=require('net');const [host,port]=(process.env.R||'127.0.0.1:3081').split(':');const C=new Map();const o=s=>process.stdout.write(s+'\\n');process.stdin.setEncoding('utf8');let b='';process.stdin.on('data',d=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const L=b.slice(0,i);b=b.slice(i+1);const sp=L.indexOf(' ');const c=sp<0?L:L.slice(0,sp);const r=sp<0?'':L.slice(sp+1);if(c==='o'){const id=r.trim();const s=net.connect(+port,host);C.set(id,s);s.on('connect',()=>o('o '+id));s.on('data',x=>o('d '+id+' '+x.toString('base64')));s.on('close',()=>{C.delete(id);o('c '+id)});s.on('error',()=>{C.delete(id);o('c '+id)});}else if(c==='d'){const j=r.indexOf(' ');const s=C.get(r.slice(0,j));if(s&&s.writable)s.write(Buffer.from(r.slice(j+1),'base64'));}else if(c==='c'){const s=C.get(r.trim());if(s)s.destroy();}}});";
    }
}



