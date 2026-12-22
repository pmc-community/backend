import asyncio
import json
from pathlib import Path

from ..base import ClientRecord


def _parse_store(raw: str, path: Path) -> dict[str, ClientRecord]:
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        # "from None": the original exception carries the file content
        raise ValueError(f"Client store is not valid JSON: {path}") from None

    invalid = ValueError(f"Client store has an invalid structure: {path}")
    if not isinstance(data, dict):
        raise invalid

    clients: dict[str, ClientRecord] = {}
    for client_key, entry in data.items():
        if not isinstance(entry, dict):
            raise invalid
        name, secret = entry.get("name"), entry.get("secret")
        if not isinstance(name, str) or not isinstance(secret, str) or not name or not secret:
            raise invalid
        if name in clients:
            raise ValueError(f'Duplicate client name "{name}" in {path}')
        clients[name] = ClientRecord(client_key, name, secret)
    return clients


class FsProvider:
    def __init__(self, file_path: str) -> None:
        self._path = Path(file_path).resolve()  # relative to the working directory
        self._version: tuple[int, int] | None = None
        self._clients: dict[str, ClientRecord] = {}

    def _load(self) -> dict[str, ClientRecord]:
        # Re-reads only when the file changes, so secrets rotate without a restart
        stat = self._path.stat()
        version = (stat.st_mtime_ns, stat.st_size)
        if version != self._version:
            clients = _parse_store(self._path.read_text(encoding="utf-8"), self._path)
            self._clients, self._version = clients, version
        return self._clients

    async def find_by_client_id(self, client_id: str) -> ClientRecord | None:
        clients = await asyncio.to_thread(self._load)
        return clients.get(client_id)