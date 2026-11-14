#!/usr/bin/env python3
"""dsh_gate —— 固定入口网关：自动注入 DSH 当前 token，并代理 HTTP + WebSocket。

手机只访问  https://3400-<instance>.sandbox.dormice.clawsgo.cn/
（token 变了不用改地址，网关自己去读 /tmp/dsh_token.txt）

- 无 cookie 的浏览器请求 → 302 到 /?token=<当前 token>
- 有 cookie → 转发到 127.0.0.1:3300（Host 头原样透传，DSH 需要它做信任校验）
- WebSocket → 握手后双向隧道
"""
import asyncio
import re

LISTEN = ('0.0.0.0', 3400)
UPSTREAM = ('172.18.0.239', 3300)
TOKEN_FILE = '/tmp/dsh_token.txt'
UPSTREAM_HOST = '3300-0fac9b35-57fc-4db6-85af-402bb29bb491.sandbox.dormice.clawsgo.cn'


def current_token():
    try:
        with open(TOKEN_FILE) as f:
            m = re.search(r'token=([A-Za-z0-9_-]{20,})', f.read())
            return m.group(1) if m else None
    except OSError:
        return None


async def pipe(reader, writer):
    try:
        while True:
            data = await reader.read(65536)
            if not data:
                break
            writer.write(data)
            await writer.drain()
    except Exception:
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass


async def handle(reader, writer):
    try:
        head = await reader.readuntil(b'\r\n\r\n')
    except Exception:
        writer.close()
        return

    text = head.decode('latin-1')
    parts = text.split('\r\n', 1)[0].split(' ')
    if len(parts) < 3:
        writer.close()
        return

    lowered = text.lower()
    is_ws = 'upgrade: websocket' in lowered
    has_cookie = 'cookie:' in lowered and 'dsh-auth' in lowered

    # 没带 cookie 时，直接把 token 拼进转发路径，让 DSH 自己下发 cookie
    if not has_cookie:
        tok = current_token()
        if tok:
            head_line, _, rest = text.partition('\r\n')
            bits = head_line.split(' ')
            if len(bits) >= 3:
                path = bits[1]
                sep = '&' if '?' in path else '?'
                if 'token=' not in path:
                    bits[1] = path + sep + 'token=' + tok
                    text = ' '.join(bits) + '\r\n' + rest
                    head = text.encode('latin-1')

    try:
        up_r, up_w = await asyncio.open_connection(*UPSTREAM)
    except Exception:
        writer.write(b'HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n')
        await writer.drain()
        writer.close()
        return

    # Host 必须改成 DSH 信任且与 cookie authority 一致的域名
    hdrs = head.decode('latin-1').split('\r\n')
    fixed = []
    for l in hdrs:
        low = l.lower()
        if low.startswith('host:'):
            fixed.append('Host: ' + UPSTREAM_HOST)
        elif low.startswith('origin:'):
            fixed.append('Origin: https://' + UPSTREAM_HOST)
        elif low.startswith('x-forwarded-host:'):
            fixed.append('X-Forwarded-Host: ' + UPSTREAM_HOST)
        elif low.startswith('x-forwarded-proto:'):
            fixed.append('X-Forwarded-Proto: https')
        elif low.startswith('referer:'):
            fixed.append('Referer: ' + l.split(' ', 1)[1].replace('3400-', '3300-'))
        else:
            fixed.append(l)
    hdrs = fixed
    head = ('\r\n'.join(hdrs)).encode('latin-1')
    up_w.write(head)
    await up_w.drain()
    await asyncio.gather(pipe(reader, up_w), pipe(up_r, writer))


async def main():
    server = await asyncio.start_server(handle, *LISTEN)
    print('gate on %s:%d -> %s:%d' % (LISTEN[0], LISTEN[1], UPSTREAM[0], UPSTREAM[1]), flush=True)
    async with server:
        await server.serve_forever()


if __name__ == '__main__':
    asyncio.run(main())





