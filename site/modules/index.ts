// The modules this site runs (modules/<name>/, see docs/architecture.md). A module has a line in each list
// it has an entry for: here for its addresses (module.ts), in server.ts for its backend, in web.ts for its
// pages' parts. Each list keeps the order its entries appear in on the site.
import type { ModuleDeclaration } from "@aihot/contracts/modules";
import chronicle from "@aihot/chronicle/module";
import analytics from "@aihot/analytics/module";
import opportunities from "@aihot/opportunities/module";
import modelEval from "@aihot/model-eval/module";
import analogs from "@aihot/analogs/module";

import mobileDownload from "../../modules/mobile-download/module.ts";

export const MODULES: readonly ModuleDeclaration[] = [chronicle, analytics, opportunities, modelEval, analogs, mobileDownload];
