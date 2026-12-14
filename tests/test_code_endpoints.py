from pathlib import Path

import pytest
from helpers import fresh_graph, run

from selfgraph.code._facts import assign_ids, file_facts
from selfgraph.code._model import ProjectModel, SourceFile
from selfgraph.code._parse import parse_file
from selfgraph.code._resolve import resolve

for _grammar in ("python", "typescript", "java", "go"):
    pytest.importorskip(f"tree_sitter_{_grammar}")

ENDPOINTS = Path(__file__).parent / "fixtures" / "code-endpoints"
EXPOSED = {
    "function:py/users.py:user endpoint:get-/users/{user_id} ",
    "function:py/users.py:user endpoint:put-/users/{user_id} ",
    "function:py/users.py:health endpoint:get-/health ",
    "function:py/items.py:read_item endpoint:get-/items/{item_id} ",
    "method:py/items.py:admin.remove endpoint:delete-/items/{item_id} ",
    "function:py/teams.py:read_team endpoint:get-/teams/{team_id} ",
    "function:py/teams.py:stats endpoint:get-/staff/stats ",
    "function:ts/server.ts:getuser endpoint:get-/users/{id} scope",
    "function:ts/orders.ts:listorders endpoint:post-/orders import",
    "file:ts/server.ts endpoint:patch-/users/{id} ",
    "method:java/accountcontroller.java:accountcontroller.get endpoint:get-/api/accounts/{id} ",
    "method:java/accountcontroller.java:accountcontroller.create endpoint:post-/api/accounts ",
    "method:java/accountcontroller.java:accountcontroller.search endpoint:get-/api/accounts/search ",
    "method:java/accountcontroller.java:accountcontroller.search endpoint:post-/api/accounts/search ",
    "function:go/main.go:health endpoint:any-/health scope",
    "method:go/main.go:server.getitem endpoint:get-/items/{id} member",
    "function:go/main.go:health endpoint:post-/orders/{id} scope",
    "function:go/main.go:health endpoint:put-/orders/{id} scope",
}
REQUESTED = {
    "function:ts/client.ts:loaduser endpoint:patch-/users/{id} [4]",
    "function:ts/client.ts:loaduser endpoint:post-/orders [6, 7]",
    "function:ts/client.ts:loaduser endpoint:delete-/items/{item_id} [8]",
    "function:py/client.py:fetch_account endpoint:get-/api/accounts/{id} [6]",
    "function:py/client.py:search endpoint:post-/api/accounts/search [10]",
    "method:java/accountclient.java:accountclient.load endpoint:get-/api/accounts/{id} [8]",
    "method:java/accountclient.java:accountclient.create endpoint:post-/api/accounts [12]",
}


def test_client_calls_with_a_literal_path_request_the_one_endpoint_they_match():
    g = fresh_graph("code-requests")
    run(g.code.index(str(ENDPOINTS)))

    async def collect():
        return [r async for r in g.relations.iterate(type="REQUESTS")]

    rows = run(collect())
    assert {f"{r.from_entity} {r.to_entity} {r.properties['lines']}" for r in rows} == REQUESTED
    [orders] = [r for r in rows if r.to_entity == "endpoint:post-/orders"]
    evidence = run(g.relations.evidence(orders.id))
    quotes = sorted(e.quote for e in evidence.items)
    assert quotes == [
        'await fetch("/orders", options);',
        'await fetch("https://api.example.com/orders", { method: "POST" });',
    ]


def test_routes_expose_their_handlers_through_endpoints_with_templated_paths():
    g = fresh_graph("code-endpoints")
    run(g.code.index(str(ENDPOINTS)))

    async def collect():
        exposed = g.relations.iterate(type="EXPOSES")
        return [e async for e in g.entities.iterate(type="Endpoint")], [r async for r in exposed]

    entities, rows = run(collect())
    exposed = {f"{r.from_entity} {r.to_entity} {r.properties.get('resolution', '')}" for r in rows}
    assert exposed == EXPOSED
    endpoints = {e.id: (e.name, e.properties) for e in entities}
    assert len(endpoints) == 18
    assert endpoints["endpoint:get-/users/{user_id}"] == (
        "GET /users/{user_id}",
        {"method": "GET", "path": "/users/{user_id}"},
    )
    assert endpoints["endpoint:any-/health"] == ("ANY /health", {"method": "ANY", "path": "/health"})
    assert not [
        eid for eid in endpoints if any(word in eid for word in ("dynamic", "hidden", "cached", "prefix", "/x"))
    ]


def test_route_evidence_quotes_the_registration_line_and_slices_back_out_of_the_text():
    text = "s = '\U0001f600'\n\nclass Api:\n    @app.route('/café/<name>', methods=('POST',))  \n    def post(self):\n        pass\n"
    model = parse_file(SourceFile(0, "api.py", "api.py", "python", text))
    project = ProjectModel(["/r"], ["r"], [model])
    assign_ids(project)
    facts = file_facts(model, resolve(project))
    [exposes] = [r for r in facts["relations"] if r["type"] == "EXPOSES"]
    assert (exposes["from_entity"], exposes["to_entity"]) == ("method:api.py:api.post", "endpoint:post-/café/{name}")
    [evidence] = exposes["evidence"]
    assert evidence["quote"] == "@app.route('/café/<name>', methods=('POST',))"
    assert text[evidence["start_offset"] : evidence["end_offset"]] == evidence["quote"]
    assert exposes["properties"] == {"lines": [4]}


ROUTERS = """from fastapi import APIRouter
import flask

plain = APIRouter()
router = APIRouter(prefix="/users", tags=["users"])


@router.get("/{id}")
def one(id): ...


@router.get("")
def many(): ...


@plain.get("/health")
def health(): ...


admin = flask.Blueprint("admin", __name__, url_prefix="/admin/")


@admin.route("/stats", methods=["GET", "POST"])
def stats(): ...


dynamic = APIRouter(prefix=BASE)


@dynamic.get("/dropped")
def dropped(): ...


def build():
    router = APIRouter(prefix=None)

    @router.put("/inner")
    def inner(): ...


@router.delete("/{id}")
def remove(id): ...


def register(router):
    @router.patch("/given")
    def given(): ...


router = make_router()


@router.post("/later")
def later(): ...


spread = APIRouter(**OPTIONS)
listed = APIRouter(*ARGUMENTS)
known = APIRouter(prefix="/known", **OPTIONS)
shared = APIRouter(prefix="/public")


@spread.get("/spread")
def spread_out(): ...


@listed.get("/listed")
def listed_out(): ...


@known.get("/a")
def known_in(): ...


class Api:
    shared = APIRouter(prefix="/private")

    @shared.get("/body")
    def body(self): ...

    def register(self):
        @shared.get("/status")
        def status(): ...
"""


def test_a_literal_prefix_on_the_router_is_part_of_its_routes_paths():
    model = parse_file(SourceFile(0, "r.py", "r.py", "python", ROUTERS))
    assert [(r.method, r.path) for r in model.routes] == [
        ("GET", "/users/{id}"),
        ("GET", "/users"),
        ("GET", "/health"),
        ("GET", "/admin/stats"),
        ("POST", "/admin/stats"),
        ("PUT", "/inner"),
        ("DELETE", "/users/{id}"),
        ("PATCH", "/given"),
        ("POST", "/later"),
        ("GET", "/known/a"),
        ("GET", "/private/body"),
        ("GET", "/public/status"),
    ]


def test_express_routes_accept_static_template_paths_only():
    text = (
        'import express, { Router } from "express";\n'
        "const api = Router();\n"
        "app.get(`/tpl`, show);\n"
        "api.post(`/items/:id`, save);\n"
        "router.get(`/users/${id}`, show);\n"
        'app.get("/plain", show);\n'
    )
    model = parse_file(SourceFile(0, "r.ts", "r.ts", "typescript", text))
    assert [(r.method, r.path, r.handler) for r in model.routes] == [
        ("GET", "/tpl", "show"),
        ("POST", "/items/{id}", "save"),
        ("GET", "/plain", "show"),
    ]


def test_express_routes_register_on_any_receiver_the_file_binds_to_an_app_or_router():
    text = (
        'import express, { Router } from "express";\n'
        'const ex = require("express");\n'
        "const server = express();\nconst api = express.Router();\nconst admin = Router();\nconst r = ex();\n"
        "const db = makeDb();\nfunction h(req, res) {}\n"
        'server.get("/a", h);\napi.post("/b", h);\nadmin.delete("/c", h);\nr.patch("/d", h);\n'
        'router.put("/e", h);\ndb.get("/f", h);\n'
    )
    model = parse_file(SourceFile(0, "r.ts", "r.ts", "typescript", text))
    assert [(r.method, r.path) for r in model.routes] == [
        ("GET", "/a"),
        ("POST", "/b"),
        ("DELETE", "/c"),
        ("PATCH", "/d"),
        ("PUT", "/e"),
    ]


def test_spring_mappings_that_set_no_path_keep_the_class_path_and_the_routes_inside():
    text = (
        '@RestController\n@RequestMapping(produces = "application/json")\nclass Items {\n'
        '  @GetMapping("/items/{id}")\n  String get(String id) { return ""; }\n}\n\n'
        '@RestController\n@RequestMapping("/api")\nclass Api {\n'
        '  @GetMapping(produces = "application/json")\n  String list() { return ""; }\n'
        '  @PostMapping(/* none */)\n  String create() { return ""; }\n'
        '  @RequestMapping(method = RequestMethod.PUT)\n  String put() { return ""; }\n'
        '  @PatchMapping(value = Paths.ONE)\n  String patch() { return ""; }\n'
        '  @DeleteMapping(Paths.ONE)\n  String delete() { return ""; }\n}\n\n'
        '@RestController\n@RequestMapping(path = Paths.ROOT, produces = "application/json")\nclass Hidden {\n'
        '  @GetMapping("/hidden")\n  String get() { return ""; }\n}\n'
    )
    model = parse_file(SourceFile(0, "Api.java", "Api.java", "java", text))
    assert [(r.method, r.path) for r in model.routes] == [
        ("GET", "/items/{id}"),
        ("GET", "/api"),
        ("POST", "/api"),
        ("PUT", "/api"),
    ]
