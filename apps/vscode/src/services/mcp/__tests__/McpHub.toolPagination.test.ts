import { afterEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ErrorCode, ListToolsResultSchema, McpError } from "@modelcontextprotocol/sdk/types.js"
import sinon from "sinon"
import { McpHub } from "../McpHub"

const first = { name: "search_tickets", inputSchema: { type: "object" } }
const last = { name: "get_ticket", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }
const cursor = "opaque:/page+2?token=a%3Db"
const nextCursor = "opaque:/page+3?token=c%3Dd"

describe("McpHub tool discovery pagination", () => {
	let settingsDir: string | undefined

	afterEach(async () => {
		if (settingsDir) {
			await rm(settingsDir, { recursive: true, force: true })
		}
	})

	async function setup() {
		const dir = await mkdtemp(join(tmpdir(), "cline-mcp-pagination-"))
		settingsDir = dir
		await writeFile(
			join(dir, "cline_mcp_settings.json"),
			JSON.stringify({ mcpServers: { paged: { autoApprove: [last.name] } } }),
		)
		const request = sinon.stub().rejects(new Error("Unexpected tools/list request"))
		const hub = Object.assign(Object.create(McpHub.prototype), {
			connections: [
				{
					server: { name: "paged", config: JSON.stringify({ timeout: 45 }), status: "connected" },
					client: { request, getServerCapabilities: () => ({ tools: {} }) },
				},
			],
			getSettingsDirectoryPath: async () => dir,
		}) as { fetchToolsList(serverName: string): Promise<unknown> }
		return { request, listTools: () => hub.fetchToolsList("paged") }
	}

	it("returns tools across an empty middle page with settings applied to later tools", async () => {
		const { request, listTools } = await setup()
		request.onFirstCall().resolves({ tools: [first], nextCursor: cursor })
		request.onSecondCall().resolves({ tools: [], nextCursor })
		request.onThirdCall().resolves({ tools: [last] })

		expect(await listTools()).toEqual([
			{ ...first, autoApprove: false },
			{ ...last, autoApprove: true },
		])
		expect(request.args).toEqual([
			[{ method: "tools/list" }, ListToolsResultSchema, { timeout: 45_000 }],
			[{ method: "tools/list", params: { cursor } }, ListToolsResultSchema, { timeout: 45_000 }],
			[{ method: "tools/list", params: { cursor: nextCursor } }, ListToolsResultSchema, { timeout: 45_000 }],
		])
	})

	it("stops on a cursor cycle without returning a partial list", async () => {
		const { request, listTools } = await setup()
		request.onFirstCall().resolves({ tools: [first], nextCursor: cursor })
		request.onSecondCall().resolves({ tools: [], nextCursor })
		request.onThirdCall().resolves({ tools: [last], nextCursor: cursor })

		expect(await listTools()).toBeUndefined()
		expect(request.callCount).toBe(3)
	})

	it("treats method-not-found on a later page as a failed refresh", async () => {
		const { request, listTools } = await setup()
		request.onFirstCall().resolves({ tools: [first], nextCursor: cursor })
		request.onSecondCall().rejects(new McpError(ErrorCode.MethodNotFound, "Method not found"))

		expect(await listTools()).toBeUndefined()
		expect(request.callCount).toBe(2)
	})

	it("keeps method-not-found on the initial request as an empty list", async () => {
		const { request, listTools } = await setup()
		request.onFirstCall().rejects(new McpError(ErrorCode.MethodNotFound, "Method not found"))

		expect(await listTools()).toEqual([])
		expect(request.callCount).toBe(1)
	})
})
