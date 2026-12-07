import type { MortgageBonification } from '../types';
// Existing app keys. Discount amounts always come from the document.
export const mortgageBonificationCatalog = [
 { key: 'salary_relationship', label: 'Nómina domiciliada', pattern: /\b(?:nomina|pension|salary|payroll)\b/ },
 { key: 'home_insurance', label: 'Seguro de hogar', pattern: /seguro (?:del? )?hogar|home insurance/ },
 { key: 'life_insurance', label: 'Seguro de vida', pattern: /seguro de vida|life insurance/ },
 { key: 'payment_protection_insurance', label: 'Protección de pagos', pattern: /proteccion de pagos|payment protection/ },
];
export const recognizeMortgageBonification = (item: Pick<MortgageBonification, 'key' | 'label'>) => {
 const text = item.label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
 return mortgageBonificationCatalog.find(entry => (entry.key === item.key || entry.pattern.test(text)) &&
   !(entry.key === 'salary_relationship' && /\b(?:plan|planes|fondos|aportaciones)\b/.test(text)));
};
export const selectMortgageBonification = (item: MortgageBonification, active: boolean): MortgageBonification => ({
 ...item, active: item.available !== false && active, status: item.available !== false && active ? 'active' : 'inactive', selectionConfirmed: true,
});
export const updateMortgageBonificationChoice = (items: MortgageBonification[], index: number, active: boolean) =>
 items.map((item, i) => i === index ? selectMortgageBonification(item, active)
 : active && items[index]?.alternativeGroup && item.alternativeGroup === items[index].alternativeGroup
 ? selectMortgageBonification(item, false) : item);
export const getMortgageLaterScenario = (items: MortgageBonification[], baseRate: number | null, maximum: number | null) => {
 const active = items.filter(item => item.active && item.available !== false && item.selectionConfirmed !== false);
 const unknown = active.some(item => typeof item.bonusPoints !== 'number' || !Number.isFinite(item.bonusPoints) || item.bonusPoints < 0);
 const groups = new Map<string, number>();
 let sum = 0;
 for (const item of active) {
   if (typeof item.bonusPoints !== 'number' || !Number.isFinite(item.bonusPoints) || item.bonusPoints < 0) continue;
   if (item.alternativeGroup) groups.set(item.alternativeGroup, Math.max(groups.get(item.alternativeGroup) ?? 0, item.bonusPoints));
   else sum += item.bonusPoints;
 }
 const selected = unknown ? null : Math.round((sum + Array.from(groups.values()).reduce((a, b) => a + b, 0)) * 10000) / 10000;
 const applied = selected === null || maximum === null || !Number.isFinite(maximum) || maximum < 0 ? null : Math.min(selected, maximum);
 return { selected, applied, rate: baseRate === null || !Number.isFinite(baseRate) || applied === null ? null : Math.max(0, Math.round((baseRate - applied) * 10000) / 10000) };
};

// An age-dependent cap need not hide an estimate when both contractual caps
// give exactly the same result. No borrower's age or applicable cap is inferred.
export const getMortgageLaterScenarioAcrossCaps = (items: MortgageBonification[], baseRate: number | null, caps: Array<number | null>) => {
 const scenarios = (caps.length ? caps : [null]).map(cap => getMortgageLaterScenario(items, baseRate, cap));
 const first = scenarios[0];
 return scenarios.every(scenario => scenario.applied === first.applied && scenario.rate === first.rate)
   ? first : { selected: first.selected, applied: null, rate: null };
};
