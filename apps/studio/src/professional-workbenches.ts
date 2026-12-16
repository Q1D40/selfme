import {
  builtinWorkbenches,
  type BuiltinWorkbenchDefinition,
} from "../../../packages/contracts/src/professional-workbench-catalog.ts";
import type { DesignIconName } from "./DesignIcon.tsx";

export {
  professionalWorkbenchCategories,
  type ProfessionalWorkbenchCategoryId,
} from "../../../packages/contracts/src/professional-workbench-catalog.ts";

export interface ProfessionalWorkbench extends BuiltinWorkbenchDefinition {
  icon: DesignIconName;
}

export const professionalWorkbenches: readonly ProfessionalWorkbench[] =
  builtinWorkbenches;
