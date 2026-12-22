import os
from collections.abc import Callable
from functools import lru_cache

from .base import ClientRecord, ClientSecretProvider
from .providers.fs_provider import FsProvider

# To add a provider: implement ClientSecretProvider, then register it here.
_PROVIDERS: dict[str, Callable[[], ClientSecretProvider]] = {
    "fs": lambda: FsProvider(os.getenv("CLIENTSTORE_PATH") or "./clientstore.json"),
}


@lru_cache(maxsize=1)
def get_client_secret_provider() -> ClientSecretProvider:
    source = os.getenv("DATA_SOURCE", "")
    factory = _PROVIDERS.get(source)
    if factory is None:
        available = ", ".join(_PROVIDERS)
        raise RuntimeError(f'Unsupported DATA_SOURCE "{source}". Available: {available}')
    return factory()


async def get_signing_secret(c: object, client_id: str) -> str | None:
    client = await get_client_secret_provider().find_by_client_id(client_id)
    return client.secret if client else None


__all__ = ["ClientRecord", "ClientSecretProvider", "get_signing_secret"]