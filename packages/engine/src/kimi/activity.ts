import { AcpFileChanges } from "../acp/file-changes.ts";
export class KimiFileChanges extends AcpFileChanges {
  constructor() {
    super("selfme.kimiFileObservation");
  }
}
