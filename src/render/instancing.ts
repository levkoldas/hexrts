import type { InstancedMesh } from 'three';

/**
 * Size an instanced draw and schedule only the live range for upload.
 *
 * Empty instanced meshes are skipped by the raster path but still traverse the
 * renderer's object pipeline in three.js. Hiding them keeps the scene's object
 * and bind-group work proportional to what is actually on screen. Instance
 * attributes are also range-limited so a partially filled capacity does not
 * upload stale matrices for the whole buffer.
 */
export function setInstanceCount(
  mesh: InstancedMesh,
  count: number,
  upload = true,
): void {
  // Instance transforms live in the instance buffer; the object itself is a
  // fixed world-space container. Skipping local matrix recomposition keeps
  // scene.updateMatrixWorld cheap when hundreds of model batches exist.
  if (mesh.matrixAutoUpdate) {
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
  }
  mesh.count = count;
  mesh.visible = count > 0;

  if (!upload) return;
  const matrices = mesh.instanceMatrix;
  matrices.clearUpdateRanges();
  if (count > 0) {
    matrices.addUpdateRange(0, count * 16);
    matrices.needsUpdate = true;
  }

  const colors = mesh.instanceColor;
  if (colors) {
    colors.clearUpdateRanges();
    if (count > 0) {
      colors.addUpdateRange(0, count * 3);
      colors.needsUpdate = true;
    }
  }
}

/** Hide an instanced mesh by zeroing its instance count and visibility. */
export function hideInstances(mesh: InstancedMesh): void {
  mesh.count = 0;
  mesh.visible = false;
}
