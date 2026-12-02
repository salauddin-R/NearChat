import asyncio, ipaddress, json, mimetypes, os, re, shutil, socket, time, uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

BASE = Path(__file__).resolve().parent
UPLOADS = BASE / "uploads"
MAX_SIZE = int(os.getenv("MAX_FILE_GB", "5")) * 1024**3   # সর্বোচ্চ ফাইল সাইজ
TTL = int(os.getenv("FILE_TTL_HOURS", "24")) * 3600        # ফাইল কতক্ষণ থাকবে
CHUNK = 8 * 1024 * 1024                                    # ৮MB করে আপলোড

rooms = {}    # room_id -> {client_id: Client}
uploads = {}  # চলমান আপলোড
files = {}    # শেষ হওয়া ফাইল


class Client:
    def __init__(self, cid, name, ws):
        self.cid, self.name, self.ws = cid, name, ws


def local_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"
    finally:
        s.close()


async def cleanup():
    while True:
        await asyncio.sleep(600)
        now = time.time()
        for d, ttl in ((files, TTL), (uploads, 6 * 3600)):
            for k, v in list(d.items()):
                if now - v["t"] > ttl:
                    d.pop(k, None)
                    v["path"].unlink(missing_ok=True)


@asynccontextmanager
async def lifespan(app):
    shutil.rmtree(UPLOADS, ignore_errors=True)
    UPLOADS.mkdir()
    task = asyncio.create_task(cleanup())
    port = os.getenv("PORT", "8000")
    print(f"\n  এই কম্পিউটারে : http://localhost:{port}")
    print(f"  অন্য ডিভাইসে  : http://{local_ip()}:{port}\n")
    yield
    task.cancel()


app = FastAPI(lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def room_for(ip, code):
    """একই রাউটার = একই পাবলিক IP। লোকাল নেটওয়ার্কে সবাই একই রুমে।"""
    code = re.sub(r"[^a-z0-9_-]", "", code.lower())[:20]
    if code:
        return "code:" + code, "রুম কোড: " + code
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return "ip:" + ip, "একই নেটওয়ার্ক"
    if a.is_private or a.is_loopback:
        return "lan", "একই নেটওয়ার্ক (LAN)"
    if a.version == 6:
        ip = str(ipaddress.ip_network(ip + "/64", strict=False))
    return "ip:" + ip, "একই রাউটার"


async def send(c, data):
    try:
        await c.ws.send_json(data)
    except Exception:
        pass


async def broadcast_users(room_id):
    members = list(rooms.get(room_id, {}).values())
    users = [{"id": c.cid, "name": c.name} for c in members]
    await asyncio.gather(*(send(c, {"type": "users", "users": users}) for c in members))


async def deliver(room_id, msg):
    members = rooms.get(room_id, {})
    for cid in {msg["from"], msg["to"]}:
        if cid in members:
            await send(members[cid], msg)


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket, name: str = "", cid: str = "", room: str = ""):
    await ws.accept()
    xff = ws.headers.get("x-forwarded-for")
    ip = xff.split(",")[0].strip() if xff else (ws.client.host if ws.client else "")
    room_id, label = room_for(ip, room)
    members = rooms.setdefault(room_id, {})
    name = re.sub(r"\s+", " ", name).strip()[:24] or "Device"
    cid = re.sub(r"[^a-zA-Z0-9]", "", cid)[:40] or uuid.uuid4().hex
    taken = {c.name.lower() for k, c in members.items() if k != cid}
    base, n = name, 2
    while name.lower() in taken:
        name, n = f"{base} ({n})", n + 1
    me = Client(cid, name, ws)
    old = members.get(cid)
    members[cid] = me
    if old:
        try:
            await old.ws.close()
        except Exception:
            pass
    await send(me, {"type": "welcome", "id": cid, "name": name, "room": label})
    await broadcast_users(room_id)
    try:
        while True:
            try:
                data = json.loads(await ws.receive_text())
            except ValueError:
                continue
            if data.get("type") == "ping":
                await send(me, {"type": "pong"})
            elif data.get("type") == "msg":
                to, text = data.get("to"), str(data.get("text", "")).strip()[:5000]
                if not text:
                    continue
                if to not in members:
                    await send(me, {"type": "error", "message": "ডিভাইসটি অফলাইন"})
                    continue
                await deliver(room_id, {"type": "msg", "id": uuid.uuid4().hex, "from": cid, "to": to,
                                        "kind": "text", "text": text, "ts": int(time.time() * 1000)})
    except Exception:
        pass
    finally:
        if members.get(cid) is me:
            members.pop(cid, None)
            if members:
                await broadcast_users(room_id)
            else:
                rooms.pop(room_id, None)


def find_client(cid):
    for rid, members in rooms.items():
        if cid in members:
            return rid, members
    return None, None


class InitBody(BaseModel):
    cid: str
    to: str
    name: str
    size: int
    tmp: str = ""


@app.post("/api/upload/init")
async def upload_init(b: InitBody):
    rid, members = find_client(b.cid)
    if not rid:
        raise HTTPException(403, "আপনি কানেক্টেড নন")
    if b.to not in members:
        raise HTTPException(404, "ডিভাইসটি অফলাইন")
    if b.size <= 0 or b.size > MAX_SIZE:
        raise HTTPException(413, "ফাইল সাইজ ঠিক নেই (সর্বোচ্চ 5GB)")
    if b.size > shutil.disk_usage(UPLOADS).free - 100 * 1024 * 1024:
        raise HTTPException(507, "সার্ভারে পর্যাপ্ত জায়গা নেই")
    name = re.sub(r"[\x00-\x1f/\\]", "", Path(b.name).name)[:200] or "file"
    fid = uuid.uuid4().hex
    path = UPLOADS / fid
    path.touch()
    uploads[fid] = {"path": path, "name": name, "size": b.size, "got": 0, "t": time.time(),
                    "room": rid, "from": b.cid, "to": b.to, "tmp": b.tmp, "lock": asyncio.Lock()}
    return {"id": fid}


@app.put("/api/upload/{fid}")
async def upload_chunk(fid: str, offset: int, request: Request):
    up = uploads.get(fid)
    if not up:
        raise HTTPException(404, "আপলোড পাওয়া যায়নি")
    async with up["lock"]:
        if offset != up["got"]:
            return JSONResponse({"detail": "offset mismatch", "got": up["got"]}, status_code=409)
        written = 0
        with open(up["path"], "r+b") as f:
            f.seek(offset)
            async for part in request.stream():
                written += len(part)
                if offset + written > up["size"]:
                    raise HTTPException(413, "ফাইল বড় হয়ে গেছে")
                f.write(part)
        up["got"] = offset + written
        up["t"] = time.time()
        done = up["got"] >= up["size"]
    if done:
        uploads.pop(fid, None)
        files[fid] = {"path": up["path"], "name": up["name"], "t": time.time()}
        await deliver(up["room"], {"type": "msg", "id": fid, "from": up["from"], "to": up["to"],
                                   "kind": "file", "name": up["name"], "size": up["size"],
                                   "url": f"/api/download/{fid}", "tmp": up["tmp"],
                                   "ts": int(time.time() * 1000)})
    return {"got": up["got"], "done": done}


@app.get("/api/download/{fid}")
async def download(fid: str):
    f = files.get(fid)
    if not f or not f["path"].exists():
        raise HTTPException(404, "ফাইল পাওয়া যায়নি (মেয়াদ শেষ হতে পারে)")
    mime = mimetypes.guess_type(f["name"])[0] or "application/octet-stream"
    return FileResponse(f["path"], filename=f["name"], media_type=mime)


@app.get("/api/health")
async def health():
    return {"ok": True}


app.mount("/", StaticFiles(directory=BASE.parent / "frontend", html=True), name="frontend")
