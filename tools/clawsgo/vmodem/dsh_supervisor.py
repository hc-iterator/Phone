#!/usr/bin/env python3
"""dsh_supervisor —— 保证容器里的 DSH web 常驻，并把当前地址写到固定文件。

    nohup python3 dsh_supervisor.py > /tmp/dsh_sup.log 2>&1 &

- 启动前自动探测本机非回环 IPv4（容器换 IP 也不怕；DSH 不接受 0.0.0.0）
- 同时信任 3300 与 3400 两个代理域名
- 每次启动后抓 token，写入 /tmp/dsh_token.txt
"""
import re
import socket
import subprocess
import time

PORT = 3300
DOMAIN = '3300-0fac9b35-57fc-4db6-85af-402bb29bb491.sandbox.dormice.clawsgo.cn'
DOMAIN2 = '3400-0fac9b35-57fc-4db6-85af-402bb29bb491.sandbox.dormice.clawsgo.cn'
LOG = '/tmp/dsh3300.log'
TOKEN_FILE = '/tmp/dsh_token.txt'


def detect_ip():
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(('223.5.5.5', 80))
        return probe.getsockname()[0]
    except OSError:
        return '127.0.0.1'
    finally:
        probe.close()


def listening(ip):
    s = socket.socket()
    s.settimeout(0.5)
    try:
        s.connect((ip, PORT))
        return True
    except OSError:
        return False
    finally:
        s.close()


def start(ip):
    cmd = (
        '~/.npm-global/bin/dsh web --host %s --port %d --no-open '
        '--trusted-host %s --trusted-host %s < /dev/null >> %s 2>&1'
        % (ip, PORT, DOMAIN, DOMAIN2, LOG)
    )
    subprocess.Popen(['bash', '-lc', cmd], start_new_session=True)
    print('started dsh web on %s:%d' % (ip, PORT), flush=True)


def grab_token():
    try:
        with open(LOG, 'r', errors='ignore') as f:
            text = f.read()
    except OSError:
        return None
    found = re.findall(r'token=([A-Za-z0-9_-]{20,})', text)
    return found[-1] if found else None


if __name__ == '__main__':
    while True:
        ip = detect_ip()
        if not listening(ip):
            print('not listening on %s, restarting' % ip, flush=True)
            start(ip)
            time.sleep(14)
        tok = grab_token()
        if tok:
            with open(TOKEN_FILE, 'w') as f:
                f.write('https://%s/?token=%s\n' % (DOMAIN, tok))
        time.sleep(15)
