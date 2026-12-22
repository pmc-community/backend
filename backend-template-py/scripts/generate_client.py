# scripts/generate_key.py
#
# Usage: generate_key.py <clientName>
import hashlib
import json
import secrets
import sys


def hash_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def main() -> None:
    if len(sys.argv) < 2 or not sys.argv[1]:
        sys.exit("Usage: generate_key.py <clientName>")

    client_name = sys.argv[1]
    client_id = secrets.token_hex(12)  # public identifier
    client_secret = f"cs_{secrets.token_hex(32)}"

    print("Give these to the consumer (secret is shown only once):")
    print(f"Client ID:     {client_id}")
    print(f"Client secret: {client_secret}")
    print("\nRecord to store:")
    record = {"name": client_name, "clientId": client_id, "secretHash": hash_secret(client_secret)}
    print(json.dumps(record, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()