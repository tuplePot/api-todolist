import type { Types } from "mongoose";

/** How much an agent may touch the open project folder in the AI office. */
export type AgentProjectAccess = "none" | "read" | "edit";
export type AgentEffort = "low" | "medium" | "high" | "xhigh" | "max";
export type AgentGender = "male" | "female";

export interface IAgent {
	/**
	 * Stable id used by the AI office (Kantor) as the employee id and folder
	 * name, e.g. "marcus-senior-swe". Unique per workspace.
	 */
	slug: string;
	name: string;
	/** Job title, e.g. "Senior Software Engineer". */
	role: string;
	team?: Types.ObjectId | null;
	/**
	 * Projects this agent works on, on top of its room's project (if any).
	 * Room project + these = every project it may take; none at all = any project.
	 */
	projects?: Types.ObjectId[];
	/** One-line mission; the office router uses it to pick who handles a message. */
	mission?: string;
	/**
	 * Shared role prompt (AgentSkill) for this agent's role. The office gets the
	 * skill's prompt with `{{AGENT_NAME}}` replaced by this agent's name.
	 */
	skill?: Types.ObjectId | null;
	/**
	 * Legacy: the agent's own full prompt from before skills. Only read as a
	 * fallback when no skill is linked; removed as soon as one is.
	 */
	rolePrompt?: string;
	color?: string;
	/** Decides how the character looks; null/unset keeps the neutral default. */
	gender?: AgentGender | null;
	/** Optional `.vrm` file name inside the office's `karakter/` folder. */
	vrm?: string | null;
	/** Claude model alias or id, e.g. "opus", "sonnet". */
	model?: string | null;
	effort?: AgentEffort | null;
	projectAccess: AgentProjectAccess;
	/**
	 * How the office works this agent's tickets. `true` = the agent writes the
	 * answer (an article, post ideas, research) and the office posts it on the
	 * ticket; no code folder needed. `false` = it changes code in the ticket's
	 * project folders (needs `projectAccess`).
	 */
	answersTickets: boolean;
	/** Read-only connector tool names (`mcp__…`) granted to this agent. */
	extraTools: string[];
	/** Extra folders (relative to the office root) the agent may read. */
	extraFolders: string[];
	workspace: Types.ObjectId;
	owner: Types.ObjectId;
	/** Display order in lists / the office. Ascending. */
	position: number;
	isArchived: boolean;
}
