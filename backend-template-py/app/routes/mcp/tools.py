
import json
from pathlib import Path

from app.route_types import RouteDefinition

# ------ MIDDLEWARES --------
from app.middleware.per_key_limiter import per_key_rate_limiter
from app.middleware.scopes import require_scope
from app.middleware.timeout_limiter import timeout_limiter
from app.middleware.no_body_limiter import no_body_limiter
from app.middleware.suspicious_request_detector import suspicious_request_detector
# ------ END MIDDLEWARES -----


def processor(route, c):
    try:
        project_root = Path(__file__).resolve().parents[3]
        file_path = project_root / "data" / "mcp" / "tools.json"

        with file_path.open("r", encoding="utf-8") as file:
            tools = json.load(file)

        return c.json(tools, 200)

    except (OSError, json.JSONDecodeError) as error:
        print(f"Failed to load MCP tools configuration: {error}")

        return c.json(
            {"error": "Unable to load MCP tools configuration."},
            500,
        )


route = RouteDefinition(
    route_type="protected",
    method="get",
    middlewares=[
        suspicious_request_detector (
            threshold = None,
            block = None,
            status = 403,
            message= "Forbidden",
            max_query_parameters = None,
            max_url_length = 50,
            on_detect = None,
            detect_scanner_user_agents = True,
            detect_malformed_user_agents = True,
            detect_sql_injection = True,
            detect_xss = True,
            detect_command_injection = True,
            detect_path_traversal = True,
            detect_prototype_pollution = True,
        ),
        no_body_limiter,
        per_key_rate_limiter(10),
        require_scope("mcp:read:tools"),
        timeout_limiter(1),
    ],
    processor=processor,
)
