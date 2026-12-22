import { farmPlanTemplate, regionTemplateFile, type FarmPlanTemplate } from '@shared/farm-plan';
import national from '../farm-plan-templates/national.json';
import northland from '../farm-plan-templates/northland.json';
import auckland from '../farm-plan-templates/auckland.json';
import waikato from '../farm-plan-templates/waikato.json';
import bayOfPlenty from '../farm-plan-templates/bay_of_plenty.json';
import gisborne from '../farm-plan-templates/gisborne.json';
import hawkesBay from '../farm-plan-templates/hawkes_bay.json';
import taranaki from '../farm-plan-templates/taranaki.json';
import manawatuWhanganui from '../farm-plan-templates/manawatu_whanganui.json';
import wellington from '../farm-plan-templates/wellington.json';
import tasman from '../farm-plan-templates/tasman.json';
import nelson from '../farm-plan-templates/nelson.json';
import marlborough from '../farm-plan-templates/marlborough.json';
import westCoast from '../farm-plan-templates/west_coast.json';
import canterbury from '../farm-plan-templates/canterbury.json';
import otago from '../farm-plan-templates/otago.json';
import southland from '../farm-plan-templates/southland.json';

// Farm plan templates, one per region (build guide C4). The content of each comes from the council's
// current guidance or the national regulations, with the documents named in its sources; nothing
// about what a plan must contain is written in the code. A region whose council has no plan format
// of its own extends the national freshwater farm plan template with the council's details.
//
// To update a template when a council changes its guidance, edit its file (and its version, sources
// and checkedOn). Plans record the version they were made with.

const base = farmPlanTemplate.parse(national);

function build(raw: unknown): FarmPlanTemplate {
  const file = regionTemplateFile.parse(raw);
  if (file.extends !== 'national') return farmPlanTemplate.parse(file);
  const { extends: _x, ...own } = file;
  return farmPlanTemplate.parse({
    ...base,
    ...own,
    version: own.version ?? base.version,
    notes: [...(own.notes ?? []), ...base.notes],
    sources: [...own.sources, ...base.sources],
  });
}

// In order north to south, as councils are usually listed
const ALL = [northland, auckland, waikato, bayOfPlenty, gisborne, hawkesBay, taranaki, manawatuWhanganui, wellington,
  tasman, nelson, marlborough, westCoast, canterbury, otago, southland].map(build);

export const TEMPLATES: readonly FarmPlanTemplate[] = ALL;

export function templateFor(key: string): FarmPlanTemplate | null {
  return ALL.find(t => t.key === key) ?? null;
}

/** The list for choosing a region: no areas or maps, just what applies there */
export function templateSummaries() {
  return ALL.map(t => ({
    key: t.key, region: t.region, council: t.council, title: t.title, kind: t.kind, version: t.version,
    checkedOn: t.checkedOn, status: t.status, councilPageRead: t.councilPageRead, councilUrl: t.councilUrl ?? null,
    areaCount: t.areas.length,
  }));
}
