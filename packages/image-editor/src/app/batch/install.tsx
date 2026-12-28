/**
 * Automation module (PRODUCT-PLAN 6.9, deliberately narrow): File › Batch…, Layer › Save Recipe… / Apply Recipe and
 * the small, movable Recipes panel (Apply Recipe › Manage Recipes…). No recorded actions or scripting (Phase 4).
 * The batch dialog loads on first use.
 */

import { useStore } from 'zustand';
import type { EditorController } from '../../ui/controller';
import { lazyPart } from '../../ui/lazyPart';
import { recipeLibrary, showRecipesPanel } from './library';
import type { MenuEntry } from '../../ui/menus';

// Everything but the menu entries loads on first use (A10: the start chunk only gets this module and the library).
const BatchDialog = lazyPart('batch', async () => (await import('./BatchDialog')).BatchDialog);
const SaveRecipeDialog = lazyPart('save-recipe', async () => (await import('./SaveRecipeDialog')).SaveRecipeDialog);
const RecipesPanel = lazyPart('recipes-panel', async () => (await import('./RecipesPanel')).RecipesPanel);

function RecipesPanelHost({ controller }: { controller: EditorController }) {
  const open = useStore(recipeLibrary(controller), (state) => state.panelOpen);
  return open ? <RecipesPanel controller={controller} /> : null;
}

export function installBatch(controller: EditorController): void {
  const t = controller.t;
  controller.features.batch = {
    enabled: () => controller.workspace.canSwitch,
    run: () => controller.showDialog({ kind: 'custom', name: 'batch' }),
  };
  controller.features.saveRecipe = {
    enabled: () => !!controller.session.document && !!controller.session.activeLayerId,
    run: () => controller.showDialog({ kind: 'custom', name: 'saveRecipe' }),
  };
  controller.dialogs.batch = (close) => <BatchDialog controller={controller} close={close} />;
  controller.dialogs.saveRecipe = (close) => <SaveRecipeDialog controller={controller} close={close} />;
  controller.panels.push(() => <RecipesPanelHost controller={controller} />);
  controller.recipeMenu = () => {
    const session = controller.session;
    const usable = !!session.document && session.canEditLayers && session.selectedLayerIds.size > 0;
    const recipes = recipeLibrary(controller).getState().recipes.filter((recipe) => recipe.steps.length > 0)
      .map((recipe): MenuEntry => ({ label: recipe.name, enabled: usable,
        run: () => void import('./actions').then(({ applyRecipeToSelection }) => applyRecipeToSelection(controller, recipe)) }));
    return [...recipes, ...(recipes.length ? ['separator' as const] : []),
      { label: t('Manage Recipes…'), enabled: true, run: () => showRecipesPanel(controller), testId: 'menu-manage-recipes' }];
  };
}
