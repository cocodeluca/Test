import React from 'react';
import type { MortgageBonification } from '../../../common/types';
import { recognizeMortgageBonification, selectMortgageBonification } from '../../../common/utils/mortgageBonifications';
export const MortgageBonificationChoices: React.FC<{ items: MortgageBonification[]; onChange: (index: number, item: MortgageBonification) => void }> = ({ items, onChange }) => <div className="fein-bonus-list">
 {items.length === 0 ? <p>No se han detectado bonificaciones en esta FEIN.</p> : null}
 {items.map((item, index) => {
 if (item.feinCategory === 'combined-offered') return null;
 const label = item.label;
 return <div className="fein-bonus-row" key={item.key + index}>
 <div className="fein-bonus-description"><strong>{label}</strong>{item.alternativeGroup ? <small>Tramo alternativo: elige solo una opción de este grupo.</small> : !recognizeMortgageBonification(item) && item.source === 'fein' ? <small>Condición contractual detectada; elige Sí o No.</small> : null}</div><span>{typeof item.bonusPoints !== 'number' || !Number.isFinite(item.bonusPoints) ? 'Sin descuento individual indicado' : `−${item.bonusPoints.toLocaleString('es-ES', { minimumFractionDigits: 2 })} puntos`}</span>
 {item.available !== false ? <div className="fein-choices" role="group" aria-label={label}>
 {[false, true].map(active => <button key={String(active)} type="button" aria-pressed={item.selectionConfirmed !== false && item.active === active} onClick={() => onChange(index, selectMortgageBonification(item, active))}>{active ? 'Sí' : 'No'}</button>)}
 </div> : null}</div>;
 })}</div>;
