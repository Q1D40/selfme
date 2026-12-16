export interface SharedArtifactOptions {
  directory: string;
  entry: string;
  uiSource: string;
  sceneSource?: string;
}
export function verifyPackagedRenderer(
  directory: string,
  archive: string,
): Promise<number>;
export function writeSharedManifest(
  options: SharedArtifactOptions,
): Promise<void>;
export function verifySharedArtifact(
  options: SharedArtifactOptions,
): Promise<void>;
