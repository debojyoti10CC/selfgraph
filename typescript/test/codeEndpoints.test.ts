import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { assignIds, fileFacts } from "../src/code/facts.js";
import type { ProjectModel } from "../src/code/model.js";
import { available, parseFile } from "../src/code/parse.js";
import { resolve } from "../src/code/resolve.js";
import { freshGraphs, KUZU_SPEC } from "./helpers.js";

const ENDPOINTS = fileURLToPath(new URL("../../tests/fixtures/code-endpoints", import.meta.url));
const ROUTERS = `from fastapi import APIRouter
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
`;
const EXPOSED = [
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
];
const REQUESTED = [
  "function:ts/client.ts:loaduser endpoint:patch-/users/{id} [4]",
  "function:ts/client.ts:loaduser endpoint:post-/orders [6, 7]",
  "function:ts/client.ts:loaduser endpoint:delete-/items/{item_id} [8]",
  "function:py/client.py:fetch_account endpoint:get-/api/accounts/{id} [6]",
  "function:py/client.py:search endpoint:post-/api/accounts/search [10]",
  "method:java/accountclient.java:accountclient.load endpoint:get-/api/accounts/{id} [8]",
  "method:java/accountclient.java:accountclient.create endpoint:post-/api/accounts [12]",
];

describe.skipIf(!["python", "typescript", "java", "go"].every((l) => available(l)))("code endpoints", () => {
  const open = freshGraphs(KUZU_SPEC, "code_endpoints");

  it("starts the paths of a router's routes with its literal prefix", async () => {
    const model = await parseFile({ root: 0, path: "r.py", source_id: "r.py", language: "python", text: ROUTERS });
    expect(model.routes.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /users/{id}",
      "GET /users",
      "GET /health",
      "GET /admin/stats",
      "POST /admin/stats",
      "PUT /inner",
      "DELETE /users/{id}",
      "PATCH /given",
      "POST /later",
      "GET /known/a",
      "GET /private/body",
      "GET /public/status",
    ]);
  });

  it("keeps the class path and the routes inside when a Spring mapping sets no path", async () => {
    const text =
      '@RestController\n@RequestMapping(produces = "application/json")\nclass Items {\n' +
      '  @GetMapping("/items/{id}")\n  String get(String id) { return ""; }\n}\n\n' +
      '@RestController\n@RequestMapping("/api")\nclass Api {\n' +
      '  @GetMapping(produces = "application/json")\n  String list() { return ""; }\n' +
      '  @PostMapping(/* none */)\n  String create() { return ""; }\n' +
      '  @RequestMapping(method = RequestMethod.PUT)\n  String put() { return ""; }\n' +
      '  @PatchMapping(value = Paths.ONE)\n  String patch() { return ""; }\n' +
      '  @DeleteMapping(Paths.ONE)\n  String delete() { return ""; }\n}\n\n' +
      '@RestController\n@RequestMapping(path = Paths.ROOT, produces = "application/json")\nclass Hidden {\n' +
      '  @GetMapping("/hidden")\n  String get() { return ""; }\n}\n';
    const model = await parseFile({ root: 0, path: "Api.java", source_id: "Api.java", language: "java", text });
    expect(model.routes.map((r) => [r.method, r.path])).toEqual([
      ["GET", "/items/{id}"],
      ["GET", "/api"],
      ["POST", "/api"],
      ["PUT", "/api"],
    ]);
  });

  it("registers Express routes on any receiver the file binds to an app or router", async () => {
    const text =
      'import express, { Router } from "express";\n' +
      'const ex = require("express");\n' +
      "const server = express();\nconst api = express.Router();\nconst admin = Router();\nconst r = ex();\n" +
      "const db = makeDb();\nfunction h(req, res) {}\n" +
      'server.get("/a", h);\napi.post("/b", h);\nadmin.delete("/c", h);\nr.patch("/d", h);\n' +
      'router.put("/e", h);\ndb.get("/f", h);\n';
    const model = await parseFile({ root: 0, path: "r.ts", source_id: "r.ts", language: "typescript", text });
    expect(model.routes.map((r) => [r.method, r.path])).toEqual([
      ["GET", "/a"],
      ["POST", "/b"],
      ["DELETE", "/c"],
      ["PATCH", "/d"],
      ["PUT", "/e"],
    ]);
  });

  it("requests the one endpoint a client call with a literal path matches", async () => {
    const g = open();
    await g.code.index(ENDPOINTS);
    const rows = [];
    for await (const r of g.relations.iterate({ type: "REQUESTS" })) rows.push(r);
    const lines = rows.map((r) => `${r.from_entity} ${r.to_entity} [${(r.properties.lines as number[]).join(", ")}]`);
    expect(lines.sort()).toEqual([...REQUESTED].sort());
    const orders = rows.find((r) => r.to_entity === "endpoint:post-/orders")!;
    const quotes = (await g.relations.evidence(orders.id)).items.map((e) => e.quote).sort();
    expect(quotes).toEqual([
      'await fetch("/orders", options);',
      'await fetch("https://api.example.com/orders", { method: "POST" });',
    ]);
  });

  it("exposes route handlers through endpoints with templated paths", async () => {
    const g = open();
    await g.code.index(ENDPOINTS);
    const exposed: string[] = [];
    for await (const r of g.relations.iterate({ type: "EXPOSES" })) {
      exposed.push(`${r.from_entity} ${r.to_entity} ${r.properties.resolution ?? ""}`);
    }
    expect(exposed.sort()).toEqual([...EXPOSED].sort());
    const endpoints = new Map<string, unknown[]>();
    for await (const e of g.entities.iterate({ type: "Endpoint" })) endpoints.set(e.id, [e.name, e.properties]);
    expect(endpoints.size).toBe(18);
    expect(endpoints.get("endpoint:get-/users/{user_id}")).toEqual([
      "GET /users/{user_id}",
      { method: "GET", path: "/users/{user_id}" },
    ]);
    expect(endpoints.get("endpoint:any-/health")).toEqual(["ANY /health", { method: "ANY", path: "/health" }]);
    const skipped = ["dynamic", "hidden", "cached", "prefix", "/x"];
    expect([...endpoints.keys()].filter((id) => skipped.some((word) => id.includes(word)))).toEqual([]);
  });

  it("accepts static template paths for Express routes", async () => {
    const text =
      'import express, { Router } from "express";\n' +
      "const api = Router();\n" +
      "app.get(`/tpl`, show);\n" +
      "api.post(`/items/:id`, save);\n" +
      `router.get(\`/users/\${id}\`, show);\n` +
      'app.get("/plain", show);\n';
    const model = await parseFile({ root: 0, path: "r.ts", source_id: "r.ts", language: "typescript", text });
    expect(model.routes.map((r) => [r.method, r.path, r.handler])).toEqual([
      ["GET", "/tpl", "show"],
      ["POST", "/items/{id}", "save"],
      ["GET", "/plain", "show"],
    ]);
  });

  it("quotes the registration line as route evidence that slices back out of the text", async () => {
    const text =
      "s = '\u{1f600}'\n\nclass Api:\n    @app.route('/café/<name>', methods=('POST',))  \n    def post(self):\n        pass\n";
    const model = await parseFile({ root: 0, path: "api.py", source_id: "api.py", language: "python", text });
    const project: ProjectModel = { roots: ["/r"], names: ["r"], files: [model] };
    assignIds(project);
    const facts = fileFacts(model, resolve(project));
    const [exposes] = facts.relations.filter((r) => r.type === "EXPOSES");
    expect([exposes!.from_entity, exposes!.to_entity]).toEqual([
      "method:api.py:api.post",
      "endpoint:post-/café/{name}",
    ]);
    const [evidence] = exposes!.evidence;
    expect(evidence!.quote).toBe("@app.route('/café/<name>', methods=('POST',))");
    expect([...text].slice(evidence!.start_offset, evidence!.end_offset).join("")).toBe(evidence!.quote);
    expect(exposes!.properties).toEqual({ lines: [4] });
  });
});
