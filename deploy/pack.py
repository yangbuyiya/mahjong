"""为本项目生成可独立执行的 Linux Docker 离线安装包。仅使用 Python 3.11 标准库。"""
import argparse
import datetime
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from urllib.request import Request, urlopen

DEPLOY = Path(__file__).resolve().parent
ROOT = DEPLOY.parent
CACHE = ROOT / ".tmp/image-build"
OUT = ROOT / "release"
# node:24-bookworm-slim 的多架构索引。更新基础镜像时同步检查 Dockerfile。
INDEX = "sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202"
ARCHES = ("amd64", "arm64")
OCI = "application/vnd.oci.image."


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def file_hash(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def base_file(kind, expected, offline, repository="library/node"):
    """按内容摘要缓存基础镜像。读取缓存和下载时都要核对摘要。"""
    path = CACHE / expected.removeprefix("sha256:")
    if path.is_file() and file_hash(path) == path.name:
        return path.read_bytes()
    if offline:
        raise ValueError(f"基础镜像缓存缺失或校验失败 {path.name}，请联网去掉 --offline 重试")
    print("下载镜像", repository, path.name[:12], flush=True)
    url = f"/v2/{repository}/{kind}/{expected}"
    headers = {"Accept": f"{OCI}index.v1+json, {OCI}manifest.v1+json, application/octet-stream"}
    for registry in ("registry-1.docker.io", "mirror.gcr.io"):
        try:
            req = Request("https://" + registry + url, headers=headers)
            if registry == "registry-1.docker.io":
                auth = f"https://auth.docker.io/token?service=registry.docker.io&scope=repository:{repository}:pull"
                with urlopen(auth, timeout=20) as response:
                    token = json.load(response)["token"]
                req.add_unredirected_header("Authorization", "Bearer " + token)
            with urlopen(req, timeout=120) as response:
                data = response.read()
            if digest(data) != expected:
                raise ValueError("基础镜像摘要错误")
        except (OSError, ValueError, KeyError) as error:
            print(registry, error, file=sys.stderr)
            continue
        path.write_bytes(data)
        return data
    raise ValueError(f"无法下载基础镜像 {expected}")


def npm_command():
    # 在 Windows 上也检查 NVM 的其他版本，不修改系统的 Node 设置。
    def supported(node):
        version = subprocess.check_output([node, "-p", "process.versions.node"], text=True)
        return tuple(map(int, version.split(".")[:2])) >= (22, 13)

    if os.name != "nt":
        if supported("node"):
            return ["npm"]
    else:
        node = shutil.which("node.exe")
        candidates = [Path(node)] if node else []
        nvm = os.getenv("NVM_HOME") or os.path.dirname(shutil.which("nvm.exe") or "")
        if nvm:
            candidates.extend(sorted(Path(nvm).glob("v*.*.*/node.exe"), reverse=True))
        for node in candidates:
            cli = node.parent / "node_modules/npm/bin/npm-cli.js"
            if cli.is_file() and supported(node):
                return [node, cli]
    raise ValueError("需要带 npm 的 Node.js 22.13 或更高版本")


def add(archive, name, data, uid=0):
    info = tarfile.TarInfo(name)
    info.size = len(data)
    info.uid = info.gid = uid
    archive.addfile(info, io.BytesIO(data))


def build_admin(stage, offline):
    """在临时目录独立构建，绝不复用旧 dist 或打包构建机的 node_modules。"""
    source = ROOT / "admin-web"
    work = stage / "admin-web"
    work.mkdir()
    for name in ("package.json", "package-lock.json", "index.html", "tsconfig.json", "vite.config.ts"):
        shutil.copyfile(source / name, work / name)
    shutil.copytree(source / "src", work / "src")
    npm = npm_command()
    options = ["--ignore-scripts", "--no-audit", "--no-fund", "--include=dev", "--replace-registry-host=never",
               "--offline" if offline else "--prefer-offline"]
    try:
        subprocess.run(npm + ["ci", *options], cwd=work, check=True)
        subprocess.run(npm + ["run", "build"], cwd=work, check=True)
    except subprocess.CalledProcessError as error:
        hint = "，请联网去掉 --offline 预热依赖缓存" if offline else ""
        raise ValueError("管理后台构建失败" + hint) from error
    output = work / "dist"
    if not (output / "index.html").is_file() or not any((output / "assets").glob("*.js")):
        raise ValueError("管理后台构建产物不完整")
    return output


def game_layer(stage, offline):
    admin = build_admin(stage, offline)
    for name in ("package.json", "package-lock.json"):
        shutil.copyfile(ROOT / name, stage / name)
    options = ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund",
               "--offline" if offline else "--prefer-offline"]
    subprocess.run(npm_command() + options, cwd=stage, check=True)
    # 当前生产依赖均为纯 JS。引入平台相关依赖时应改用 Linux Docker 构建。
    sources = [(ROOT, name) for name in ("server", "public", "deploy/probe.mjs")]
    sources += [(stage, name) for name in ("package.json", "package-lock.json", "node_modules")]
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as archive:
        # Match Dockerfile. Docker copies this private, node-owned child into a new /data volume.
        account = tarfile.TarInfo("data/account")
        account.type = tarfile.DIRTYPE
        account.mode = 0o700
        account.uid = account.gid = 1000
        archive.addfile(account)
        for file in sorted(admin.rglob("*")):
            if file.is_dir():
                continue
            if file.is_symlink() or file.suffix not in {".html", ".js", ".css", ".svg", ".webp", ".woff2", ".png"}:
                raise ValueError(f"后台构建产物包含非发布文件 {file.name}")
            add(archive, "app/public/admin/" + file.relative_to(admin).as_posix(), file.read_bytes(), uid=1000)
        for root, name in sources:
            src = root / name
            files = sorted(src.rglob("*")) if src.is_dir() else [src]
            for path in files:
                if path.is_relative_to(ROOT / "public/admin"):
                    continue
                if path.is_symlink() or path.suffix.lower() in {".node", ".exe", ".dll", ".so", ".dylib"}:
                    raise ValueError(f"离线打包不支持链接或原生依赖 {path}")
                if (path.is_dir() or path.name.startswith((".env", ".local-config", "smtp-address.json")) or
                        path.name.lower().endswith(".env") or path.name.lower() == "turnserver.conf" or
                        ".sqlite" in path.name.lower()):
                    continue
                add(archive, "app/" + path.relative_to(root).as_posix(), path.read_bytes(), uid=1000)
    return buf.getvalue()


def build_image(dest, arch, tag, app, offline):
    index = json.loads(base_file("manifests", INDEX, offline))
    entry = next(m for m in index["manifests"] if m["platform"]["os"] == "linux"
                 and m["platform"]["architecture"] == arch)
    manifest = json.loads(base_file("manifests", entry["digest"], offline))
    cfg = json.loads(base_file("blobs", manifest["config"]["digest"], offline))
    if (cfg["os"], cfg["architecture"]) != ("linux", arch):
        raise ValueError("基础镜像架构错误")
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    cfg["created"] = stamp
    runtime = cfg["config"]
    runtime["Env"] += ["NODE_ENV=production", "HOST=0.0.0.0", "PORT=3000",
                       "MAHJONG_DATA_DIR=/data/account"]
    runtime.update(User="node", WorkingDir="/app", ExposedPorts={"3000/tcp": {}},
                   Cmd=["node", "server/index.js"])
    cfg["history"].append({"created": stamp, "created_by": "COPY game and production dependencies /app/"})
    cfg["rootfs"]["diff_ids"].append(digest(app))

    write_image(dest, arch, f"mahjong:{tag}", manifest, encode(cfg), offline, "library/node", app)


def encode(obj):
    return json.dumps(obj, separators=(",", ":")).encode()


def write_image(dest, arch, ref, manifest, config_bytes, offline, repository, app=None):

    def blob_path(desc):
        return "blobs/sha256/" + desc["digest"].removeprefix("sha256:")

    # 同时写入 OCI 索引和 docker load 使用的 manifest.json。
    with tarfile.open(dest, "w", format=tarfile.USTAR_FORMAT) as archive:
        def blob(media_type, data):
            desc = {"mediaType": OCI + media_type, "digest": digest(data), "size": len(data)}
            add(archive, blob_path(desc), data)
            return desc

        layers = []
        for layer in manifest["layers"]:
            raw = gzip.decompress(base_file("blobs", layer["digest"], offline, repository))
            layers.append(blob("layer.v1.tar", raw))
            del raw
        if app is not None:
            layers.append(blob("layer.v1.tar", app))
        if [item["digest"] for item in layers] != json.loads(config_bytes)["rootfs"]["diff_ids"]:
            raise ValueError("镜像层摘要与配置不符")
        config = blob("config.v1+json", config_bytes)
        image = blob("manifest.v1+json", encode({
            "schemaVersion": 2, "mediaType": OCI + "manifest.v1+json", "config": config, "layers": layers
        }))
        image["annotations"] = {"io.containerd.image.name": "docker.io/library/" + ref,
                                "org.opencontainers.image.ref.name": ref}
        image["platform"] = {"os": "linux", "architecture": arch}
        add(archive, "index.json", encode({"schemaVersion": 2, "mediaType": OCI + "index.v1+json",
                                          "manifests": [image]}))
        add(archive, "oci-layout", encode({"imageLayoutVersion": "1.0.0"}))
        add(archive, "manifest.json", encode([{"Config": blob_path(config), "RepoTags": [ref],
                                               "Layers": [blob_path(item) for item in layers]}]))
    crane = shutil.which("crane")
    if crane:
        subprocess.run([crane, "validate", "--tarball", dest], check=True)


def make_package(stage, tag, arch, app, offline):
    print(f"打包 mahjong:{tag} (linux/{arch})", flush=True)
    tar = stage / f"mahjong-{arch}.tar"
    build_image(tar, arch, tag, app, offline)
    image = tar.with_suffix(".tar.gz")
    with tar.open("rb") as src, gzip.open(image, "wb", compresslevel=4) as dst:
        shutil.copyfileobj(src, dst, 1024 * 1024)
    with gzip.open(image, "rb") as src:
        if hashlib.file_digest(src, "sha256").hexdigest() != file_hash(tar):
            raise ValueError("镜像压缩校验失败")
    package = stage / f"mahjong-{tag}-{arch}.run"
    return image, package, write_installer(image, package, tag, arch)


def write_installer(image, package, tag, arch):
    """允许仅更新安装脚本，保留已发布版本的原始镜像。"""
    sha = file_hash(image)
    header = (DEPLOY / "install.sh.in").read_text(encoding="utf-8")
    run = (DEPLOY / "run.sh").read_text(encoding="utf-8")
    sampler = (DEPLOY / "monitor.sh").read_text(encoding="utf-8").rstrip()
    monitor = (DEPLOY / "monitor-install.sh.in").read_text(encoding="utf-8")
    monitor = monitor.replace("@MONITOR_SCRIPT@", sampler).rstrip() + "\n"
    header = (header.replace("@ARCH@", arch).replace("@TAG@", tag)
              .replace("@SIZE@", str(image.stat().st_size)).replace("@SHA256@", sha)
              .replace("@MONITOR_INSTALL@", monitor.rstrip())
              .replace("@MONITOR_SHA256@", hashlib.sha256(monitor.encode()).hexdigest())
              .replace("@RUN_SCRIPT@", run.rstrip()))
    with package.open("wb") as dst, image.open("rb") as src:
        dst.write((header.rstrip() + "\n").encode())
        shutil.copyfileobj(src, dst, 1024 * 1024)
    return sha


def publish(src):
    dest = OUT / src.name
    try:
        src.replace(dest)
    except PermissionError:
        # Windows 的 IDE 可能允许写入归档，却一直持有禁止重命名的读取句柄。
        if os.name != "nt" or not dest.is_file() or dest.is_symlink():
            raise
        backup = src.with_name(src.name + ".previous")
        shutil.copyfile(dest, backup)
        try:
            shutil.copyfile(src, dest)
            if file_hash(dest) != file_hash(src):
                raise ValueError(f"写入校验失败 {dest}")
        except BaseException:
            if file_hash(dest) != file_hash(backup):
                shutil.copyfile(backup, dest)
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag", nargs="?", default=json.loads((ROOT / "package.json").read_bytes())["version"])
    parser.add_argument("--arch", choices=(*ARCHES, "all"), default="amd64")
    parser.add_argument("--offline", action="store_true", help="只使用已有的 npm 和基础镜像缓存")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}", args.tag):
        parser.error("镜像版本号格式错误")
    CACHE.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(exist_ok=True)
    arches = ARCHES if args.arch == "all" else [args.arch]
    with tempfile.TemporaryDirectory(dir=CACHE) as work:
        stage = Path(work)
        app = game_layer(stage, args.offline)
        results = [make_package(stage, args.tag, arch, app, args.offline) for arch in arches]
        # 单架构更新时保留另一份镜像已有的校验值，不为未经校验的旧文件生成新摘要。
        checklist = OUT / "mahjong-images.sha256"
        hashes = {}
        if checklist.exists():
            for line in checklist.read_text(encoding="utf-8").splitlines():
                if re.fullmatch(r"[0-9a-f]{64}  mahjong-(amd64|arm64)\.tar\.gz", line):
                    sha, filename = line.split()
                    if (OUT / filename).is_file():
                        hashes[filename] = sha
        for image, package, sha in results:
            hashes[image.name] = sha
            publish(image)
            publish(package)
        text = "".join(f"{hashes[name]}  {name}\n" for name in sorted(hashes))
        tmp = stage / checklist.name
        tmp.write_text(text, encoding="utf-8", newline="\n")
        publish(tmp)
        for _, package, _ in results:
            checksum = stage / (package.name + ".sha256")
            checksum.write_text(f"{file_hash(OUT / package.name)}  {package.name}\n", encoding="ascii", newline="\n")
            publish(checksum)
            print("上传文件", OUT / package.name)
            print("服务器执行  bash", package.name)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"打包失败，{error}")
