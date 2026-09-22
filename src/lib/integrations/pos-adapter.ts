import { nostroFixtureMenu } from "@/lib/catalog/fixture";
import type { MenuSnapshot } from "@/types/ordering";

export interface PosAdapter {
  getMenuSnapshot(tenantId: string): Promise<MenuSnapshot>;
}

export class FixturePosAdapter implements PosAdapter {
  constructor(private readonly menuSnapshot: MenuSnapshot = nostroFixtureMenu) {}

  async getMenuSnapshot(tenantId: string): Promise<MenuSnapshot> {
    if (tenantId !== this.menuSnapshot.tenantId) {
      throw new Error("Fixture menu does not belong to the requested tenant");
    }

    return structuredClone(this.menuSnapshot);
  }
}
