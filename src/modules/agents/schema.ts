import mongoose, { Schema } from "mongoose";
import type { IAgent } from "./types";

const AgentSchema = new Schema<IAgent>(
	{
		slug: {
			type: String,
			required: true,
			trim: true,
			lowercase: true,
			maxlength: 60,
		},
		name: { type: String, required: true, trim: true, maxlength: 80 },
		role: { type: String, required: true, trim: true, maxlength: 120 },
		team: { type: Schema.Types.ObjectId, ref: "AgentTeam", default: null },
		projects: [{ type: Schema.Types.ObjectId, ref: "Project" }],
		mission: { type: String, maxlength: 500 },
		skill: { type: Schema.Types.ObjectId, ref: "AgentSkill", default: null },
		// Legacy per-agent prompt; new agents use `skill` instead.
		rolePrompt: { type: String, maxlength: 20000 },
		color: { type: String },
		gender: { type: String, enum: ["male", "female", null], default: null },
		vrm: { type: String, default: null },
		model: { type: String, default: null },
		effort: {
			type: String,
			enum: ["low", "medium", "high", "xhigh", "max", null],
			default: null,
		},
		projectAccess: {
			type: String,
			enum: ["none", "read", "edit"],
			default: "none",
		},
		answersTickets: { type: Boolean, default: false },
		extraTools: { type: [String], default: [] },
		extraFolders: { type: [String], default: [] },
		workspace: {
			type: Schema.Types.ObjectId,
			ref: "Workspace",
			required: true,
		},
		owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
		position: { type: Number, default: 0 },
		isArchived: { type: Boolean, default: false },
	},
	{ timestamps: true },
);

// One slug per workspace — the office uses it as a folder name.
AgentSchema.index({ workspace: 1, slug: 1 }, { unique: true });
AgentSchema.index({ workspace: 1, isArchived: 1, position: 1 });
AgentSchema.index({ team: 1 });
AgentSchema.index({ projects: 1 });
AgentSchema.index({ skill: 1 });

export const Agent = mongoose.model<IAgent>("Agent", AgentSchema);
