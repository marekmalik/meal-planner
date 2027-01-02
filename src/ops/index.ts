import { addProducts, addToCart, cartCandidates, getRohlikCart } from './cart.js';
import { recordCookedMeal } from './cooked.js';
import { getHistory } from './history.js';
import { setNextMeals } from './nextMeals.js';
import { getPantry, updatePantry } from './pantry.js';
import { getWeekPlan, previewPlan, sendWeek } from './plan.js';
import { proposeRecipe } from './proposeRecipe.js';
import { setRecipeStatus } from './recipeStatus.js';
import { fixRecipes, reviewRecipes } from './recipeReview.js';
import { checkRecipes, getRecipe, listRecipes } from './recipes.js';
import { rerollDay } from './reroll.js';
import { finishRohlikLogin, startRohlikLogin } from './rohlikLogin.js';
import { getSchedule, pause, resume, setSchedule } from './schedule.js';
import { runTick } from './tick.js';
import type { Ops } from './types.js';

export {
  addProducts,
  addToCart,
  cartCandidates,
  checkRecipes,
  getHistory,
  getPantry,
  getRecipe,
  getRohlikCart,
  getSchedule,
  getWeekPlan,
  listRecipes,
  pause,
  previewPlan,
  proposeRecipe,
  rerollDay,
  resume,
  runTick,
  sendWeek,
  setNextMeals,
  setRecipeStatus,
  setSchedule,
  reviewRecipes,
  fixRecipes,
  recordCookedMeal,
  startRohlikLogin,
  updatePantry,
  finishRohlikLogin,
};

const _ops: Ops = {
  previewPlan,
  getWeekPlan,
  runTick,
  rerollDay,
  addToCart,
  getSchedule,
  setSchedule,
  pause,
  setNextMeals,
  cartCandidates,
  addProducts,
  getRohlikCart,
  resume,
  getHistory,
  getPantry,
  listRecipes,
  getRecipe,
  checkRecipes,
  proposeRecipe,
  setRecipeStatus,
  reviewRecipes,
  fixRecipes,
  recordCookedMeal,
  updatePantry,
};

export const ops = _ops;
