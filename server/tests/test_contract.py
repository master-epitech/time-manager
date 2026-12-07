import pathlib
import re

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
CANDIDATES = [
    ROOT / "db" / "Time Manager API v1 simple",
    ROOT.parent / "docs" / "api",
]
CONTRACT_DIR = next((path for path in CANDIDATES if path.exists()), CANDIDATES[0])


def _contract_operations() -> set[tuple[str, str]]:
    operations = set()
    for request_file in CONTRACT_DIR.rglob("*.request.yaml"):
        data = yaml.safe_load(request_file.read_text())
        url = data["url"].split("?")[0].replace("{{base_url}}", "/v1")
        url = re.sub(r":([a-zA-Z_]+)", r"{\1}", url)
        operations.add((data["method"].upper(), url))
    return operations


def test_contract_operations_are_all_exposed(client):
    spec = client.get("/openapi.json").json()
    exposed = {(method.upper(), path) for path, item in spec["paths"].items() for method in item}
    missing = sorted(_contract_operations() - exposed)
    assert not missing, f"Routes du contrat absentes de l'API : {missing}"


def test_contract_has_103_operations(client):
    assert len(_contract_operations()) == 103
