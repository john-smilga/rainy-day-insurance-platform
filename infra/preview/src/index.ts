// Pulumi runs this to make or update the environment of one pull request.

import { getStack } from "@pulumi/pulumi";
import { checkStack, readInput } from "./input.js";
import { createPreview } from "./preview.js";

const input = readInput(process.env.PREVIEW_INPUT);
checkStack(getStack(), input);
const { version } = createPreview(input);

/** The one-off containers that make the database start exactly this version. */
export const taskDefinition = version.arn;
