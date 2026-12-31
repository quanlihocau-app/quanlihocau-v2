import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);

function loadTs(path) {
    const code = ts.transpileModule(fs.readFileSync(path, "utf8"), {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            esModuleInterop: true,
        },
    }).outputText;
    const exports = {};
    const module = { exports };
    vm.runInNewContext(code, {
        exports,
        module,
        require: nodeRequire,
        URL,
    });
    return module.exports;
}

const actionReason = loadTs("src/lib/action-reason.ts");

test("validateActionReason rejects missing, blank, or too-short reasons", () => {
    assert.equal(actionReason.validateActionReason(undefined).ok, false);
    assert.equal(actionReason.validateActionReason(null).ok, false);
    assert.equal(actionReason.validateActionReason("").ok, false);
    assert.equal(actionReason.validateActionReason("   ").ok, false);
    assert.equal(actionReason.validateActionReason("ab").ok, false);
    assert.equal(actionReason.validateActionReason("  xy  ").ok, false);
});

test("validateActionReason accepts and trims valid reasons", () => {
    const res = actionReason.validateActionReason("  Khách đổi ý  ");
    assert.equal(res.ok, true);
    assert.equal(res.reason, "Khách đổi ý");
});

test("parseActionReasonFromRequest extracts reason from JSON body or query fallback", async () => {
    const reqWithBody = new Request("http://localhost/api/customers/1", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Nhập nhầm khách hàng" }),
    });
    const resBody = await actionReason.parseActionReasonFromRequest(reqWithBody);
    assert.equal(resBody.ok, true);
    assert.equal(resBody.reason, "Nhập nhầm khách hàng");

    const reqWithQuery = new Request(
        "http://localhost/api/customers/1?reason=Kh%C3%B4ng%20c%C3%B2n%20d%C3%B9ng",
        { method: "DELETE" },
    );
    const resQuery = await actionReason.parseActionReasonFromRequest(reqWithQuery);
    assert.equal(resQuery.ok, true);
    assert.equal(resQuery.reason, "Không còn dùng");

    const reqMissing = new Request("http://localhost/api/customers/1", {
        method: "DELETE",
    });
    const resMissing = await actionReason.parseActionReasonFromRequest(reqMissing);
    assert.equal(resMissing.ok, false);
});
