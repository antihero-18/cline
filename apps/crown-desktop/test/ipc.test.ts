import { describe, expect, test } from "bun:test";
import {
	engineEventSchemas,
	engineRequestSchemas,
	planDecisionSchema,
	projectPathSchema,
	saveProviderKeySchema,
	themePreferenceSchema,
} from "../src/shared/ipc";

describe("IPC validation", () => {
	test("accepts only known theme preferences", () => {
		expect(themePreferenceSchema.parse("system")).toBe("system");
		expect(themePreferenceSchema.parse("light")).toBe("light");
		expect(themePreferenceSchema.parse("dark")).toBe("dark");
		expect(themePreferenceSchema.safeParse("darkk").success).toBe(false);
		expect(themePreferenceSchema.safeParse(null).success).toBe(false);
	});

	test("refuses malformed project paths", () => {
		expect(projectPathSchema.safeParse("").success).toBe(false);
		expect(projectPathSchema.safeParse(42).success).toBe(false);
	});

	test("refuses malformed engine requests", () => {
		expect(
			engineRequestSchemas.send.safeParse({ sessionId: "s1", text: "" })
				.success,
		).toBe(false);
		expect(
			engineRequestSchemas.send.safeParse({
				sessionId: "s1",
				text: "hi",
				extra: true,
			}).success,
		).toBe(false);
		expect(
			engineRequestSchemas.setMode.safeParse({ sessionId: "s1", mode: "yolo" })
				.success,
		).toBe(false);
		expect(
			engineRequestSchemas.approve.safeParse({ sessionId: "s1" }).success,
		).toBe(false);
		expect(
			engineRequestSchemas.openProject.safeParse({ path: "" }).success,
		).toBe(false);
	});

	test("accepts valid engine requests", () => {
		expect(
			engineRequestSchemas.send.parse({
				sessionId: "s1",
				text: "Explain this project",
			}).text,
		).toBe("Explain this project");
		expect(
			engineRequestSchemas.setMode.parse({ sessionId: "s1", mode: "act" }).mode,
		).toBe("act");
		expect(engineRequestSchemas.githubSignIn.parse({})).toEqual({});
	});

	test("validates provider key requests", () => {
		expect(
			saveProviderKeySchema.safeParse({ providerId: "anthropic", apiKey: "x" })
				.success,
		).toBe(true);
		expect(
			saveProviderKeySchema.safeParse({
				providerId: "anthropic",
				apiKey: "   ",
			}).success,
		).toBe(false);
		expect(
			saveProviderKeySchema.safeParse({ providerId: "cline", apiKey: "x" })
				.success,
		).toBe(false);
		expect(
			saveProviderKeySchema.safeParse({
				providerId: "anthropic",
				apiKey: "x",
				extra: true,
			}).success,
		).toBe(false);
	});

	test("validates session start model fields", () => {
		expect(
			engineRequestSchemas.startSession.safeParse({
				projectPath: "/tmp/demo",
				providerId: "anthropic",
				modelId: "claude-sonnet-5-5",
			}).success,
		).toBe(true);
		expect(
			engineRequestSchemas.startSession.safeParse({
				projectPath: "/tmp/demo",
				providerId: "made-up",
			}).success,
		).toBe(false);
		expect(
			engineRequestSchemas.startSession.safeParse({
				projectPath: "/tmp/demo",
				mode: "act",
			}).success,
		).toBe(true);
		expect(
			engineRequestSchemas.startSession.safeParse({
				projectPath: "/tmp/demo",
				mode: "yolo",
			}).success,
		).toBe(false);
	});

	test("validates plan decision payloads", () => {
		expect(
			planDecisionSchema.safeParse({
				planId: "plan-1",
				decision: "approve_auto",
			}).success,
		).toBe(true);
		expect(
			planDecisionSchema.safeParse({
				planId: "plan-1",
				decision: "reject",
				comment: "x".repeat(2000),
			}).success,
		).toBe(true);
		expect(
			planDecisionSchema.safeParse({
				planId: "plan-1",
				decision: "reject",
				comment: "x".repeat(2001),
			}).success,
		).toBe(false);
		expect(
			planDecisionSchema.safeParse({ planId: "plan-1", decision: "yolo" })
				.success,
		).toBe(false);
		expect(
			planDecisionSchema.safeParse({ planId: "", decision: "approve" }).success,
		).toBe(false);
		expect(
			planDecisionSchema.safeParse({
				planId: "plan-1",
				decision: "approve",
				extra: true,
			}).success,
		).toBe(false);
		expect(
			engineRequestSchemas.planDecision.safeParse({
				planId: "plan-1",
				decision: "approve",
			}).success,
		).toBe(true);
	});

	test("refuses malformed engine events", () => {
		expect(
			engineEventSchemas.textDelta.safeParse({
				sessionId: "s1",
				messageId: "m1",
				text: 5,
			}).success,
		).toBe(false);
		expect(
			engineEventSchemas.approvalNeeded.safeParse({
				sessionId: "s1",
				requestId: "r1",
			}).success,
		).toBe(false);
		expect(engineEventSchemas.error.safeParse({ message: "" }).success).toBe(
			false,
		);
	});
});
