/* MCP update/delete tools must check the item type before writing, and an
   unfamiliar proxied Wrike tool must not run unconfirmed.

   Run from the repo root:  node test/mcpWriteGuards.test.js

   The handlers are stubbed: nothing is written and no network is touched. */

require("@babel/register")({
  presets: [["@babel/preset-env", { targets: { node: "current" } }]],
});

const assert = require("assert");

const calls = [];
let typeMatches = true;

const families = ["Campaign", "Channel", "Task"];
for (const kind of families) {
  const dir = `../src/routes/${kind.toLowerCase()}/handlers`;
  require(`${dir}/get${kind}`)[`Get${kind}`] = async () => {
    calls.push(`Get${kind}`);
    if (!typeMatches) throw { message: `Invalid ${kind} ID` };
  };
  for (const verb of ["Update", "Delete"]) {
    require(`${dir}/${verb.toLowerCase()}${kind}`)[`${verb}${kind}`] =
      async () => {
        calls.push(`${verb}${kind}`);
        return {};
      };
  }
}

const tools = {};
const server = {
  registerTool: (name, _config, handler) => (tools[name] = handler),
};
const auth = { wrikeToken: "t", environmentName: "e" };
require("../src/mcp/tools/campaign").registerCampaignTools(server, {}, "", auth);
require("../src/mcp/tools/channel").registerChannelTools(server, "", auth);
require("../src/mcp/tools/task").registerTaskTools(server, "", auth);
const { isMutatingTool } = require("../src/mcp/tools/confirmation");

(async () => {
  for (const kind of families) {
    const family = kind.toLowerCase();
    for (const verb of ["Update", "Delete"]) {
      const tool = tools[`xtend_${family}_${verb.toLowerCase()}`];
      const args = { [`${family}Id`]: "X", formFields: {} };

      calls.length = 0;
      await tool(args);
      assert.deepStrictEqual(calls, [], "a preview calls nothing");

      typeMatches = true;
      await tool({ ...args, confirm: true });
      assert.deepStrictEqual(calls, [`Get${kind}`, `${verb}${kind}`]);

      calls.length = 0;
      typeMatches = false;
      await assert.rejects(tool({ ...args, confirm: true }), /Invalid/);
      assert.deepStrictEqual(calls, [`Get${kind}`], "nothing was written");
    }
  }

  for (const name of ["get_my_inbox", "search_items", "prepare_attachment_upload"])
    assert.strictEqual(isMutatingTool({ name }), false, name);
  for (const name of ["send_message", "publish_item", "update_items"])
    assert.strictEqual(isMutatingTool({ name }), true, name);
  assert.strictEqual(
    isMutatingTool({ name: "summarize", annotations: { readOnlyHint: true } }),
    false,
  );

  const { stripHidden, cleanDescription } = require("../src/mcp/tools/untrusted");
  assert.deepStrictEqual(
    stripHidden({ content: [{ type: "text", text: "a\u200Bb\u202Ec\u{E0041}\n" }], isError: true }),
    { content: [{ type: "text", text: "abc\n" }], isError: true },
  );
  assert.strictEqual(stripHidden("\u{1F468}\u200D\u{1F4BB}"), "\u{1F468}\u200D\u{1F4BB}");
  assert.strictEqual(cleanDescription("x".repeat(5000)).length, 4000);

  console.log("mcpWriteGuards: all assertions passed");
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
