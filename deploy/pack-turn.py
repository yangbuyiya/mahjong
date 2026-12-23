"""单独准备 Coturn 离线镜像，不包含游戏、密钥或站点配置。"""
import argparse
import gzip
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from pack import CACHE, OUT, base_file, file_hash, publish, write_image

# coturn/coturn:4.19.2 官方清单中对应 Linux 平台的不可变摘要。
VERSION = "4.19.2"
MANIFESTS = {
    "amd64": "sha256:2c2a2854c5fc6151c0512a172664a2083b5e1365b32e07b99886d3340cbcd9d0",
    "arm64": "sha256:820450023c8489ece54e5234b2311ead8719d7170d758a09219f349ab71be86a",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arch", choices=MANIFESTS, default="amd64")
    parser.add_argument("--offline", action="store_true", help="仅用本机缓存")
    args = parser.parse_args()
    arch = args.arch
    CACHE.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(exist_ok=True)
    repository = "coturn/coturn"
    meta = json.loads(base_file("manifests", MANIFESTS[arch], args.offline, repository))
    config = base_file("blobs", meta["config"]["digest"], args.offline, repository)
    info = json.loads(config)
    if (info["os"], info["architecture"]) != ("linux", arch):
        raise ValueError("Coturn 镜像架构错误")
    with tempfile.TemporaryDirectory(dir=CACHE) as work:
        tar = Path(work) / f"mahjong-turn-{VERSION}-{arch}.tar"
        write_image(tar, arch, f"mahjong-turn:{VERSION}", meta, config, args.offline, repository)
        image = tar.with_suffix(".tar.gz")
        with tar.open("rb") as src, gzip.open(image, "wb", compresslevel=4) as out:
            shutil.copyfileobj(src, out, 1024 * 1024)
        checklist = Path(work) / (image.name + ".sha256")
        checklist.write_text(f"{file_hash(image)}  {image.name}\n", encoding="ascii", newline="\n")
        publish(image)
        publish(checklist)
        print("已生成", OUT / image.name, "和校验清单。导入后核对镜像 ID", meta["config"]["digest"])


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"中转镜像打包失败，{error}")
