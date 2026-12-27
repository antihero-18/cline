import { describe, expect, test } from "bun:test";
import {
	engineEventSchemas,
	engineRequestSchemas,
	projectPathSchema,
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
