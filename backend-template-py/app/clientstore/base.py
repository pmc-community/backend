from dataclasses import dataclass, field
from typing import Protocol


@dataclass(frozen=True)
class ClientRecord:
    id: str
    name: str
    secret: str = field(repr=False)  # keeps secrets out of logs


class ClientSecretProvider(Protocol):
    """Contract every secret source (fs, database, vault, ...) must implement."""

    async def find_by_client_id(self, client_id: str) -> ClientRecord | None:
        """client_id is the client's name. Returns None for unknown clients."""
        ...