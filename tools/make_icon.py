"""Generate app-icon.png (1024x1024), then run: npm run icons"""
import zlib, struct
W = H = 1024
def px(x, y):
    r = 200
    cx = min(max(x, r), W - r); cy = min(max(y, r), H - r)
    if (x - cx) ** 2 + (y - cy) ** 2 > r * r: return (0, 0, 0, 0)
    dx = abs(x - W / 2); dy = abs(y - H / 2)
    if dx / 260 + dy / 380 < 1 and not (dx < 22 and H / 2 - 40 < y < H / 2 + 140): return (244, 244, 240, 255)
    return (28, 28, 30, 255)
raw = b''.join(b'\x00' + b''.join(bytes(px(x, y)) for x in range(W)) for y in range(H))
def ch(t, d):
    c = struct.pack('>I', len(d)) + t + d
    return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
png = b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', W, H, 8, 6, 0, 0, 0)) + ch(b'IDAT', zlib.compress(raw, 9)) + ch(b'IEND', b'')
open('app-icon.png', 'wb').write(png)
