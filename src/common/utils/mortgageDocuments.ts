import { recognizeMortgageBonification } from './mortgageBonifications';
import type {
  Mortgage,
  MortgageBonification,
  OpportunityAttachment,
  OpportunityFieldExtractionConfidence,
  Property,
} from '../types';

const buildId = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const normalizeWhitespace = (value: string) => value.replace(/\s+/g, ' ').trim();

const normalizeTextForMatch = (value: string) =>
  normalizeWhitespace(
    value
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
  );

const normalizeLineBreaks = (value: string) =>
  value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

const normalizeDocumentText = (value: string) =>
  normalizeLineBreaks(value)
    .split('\n')
    .map((line) => normalizeWhitespace(line))
    .filter(Boolean)
    .join('\n');

const toFieldStatus = (
  confidence: OpportunityFieldExtractionConfidence,
  status: 'extracted' | 'missing' | 'ambiguous'
): MortgageDocumentFieldStatus => {
  if (status === 'missing') return 'missing';
  if (status === 'ambiguous') return 'needs_user_confirmation';
  return confidence === 'high' ? 'found_high_confidence' : 'found_low_confidence';
};

const parseLocalizedNumber = (rawValue: string): number => {
  const cleaned = rawValue
    .replace(/[^\d,.-]/g, '')
    .replace(/\u00a0/g, '')
    .trim();

  if (!cleaned) {
    return 0;
  }

  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');

  if (hasComma && hasDot) {
    const lastComma = cleaned.lastIndexOf(',');
    const lastDot = cleaned.lastIndexOf('.');
    const decimalSeparator = lastComma > lastDot ? ',' : '.';
    const thousandsSeparator = decimalSeparator === ',' ? '.' : ',';

    return Number(
      cleaned.replace(new RegExp(`\\${thousandsSeparator}`, 'g'), '').replace(decimalSeparator, '.')
    );
  }

  if (hasComma) {
    const commaCount = cleaned.split(',').length - 1;
    if (commaCount > 1 || /,\d{3}$/.test(cleaned)) {
      return Number(cleaned.replace(/,/g, ''));
    }
    return Number(cleaned.replace(',', '.'));
  }

  if (hasDot) {
    const dotCount = cleaned.split('.').length - 1;
    if (dotCount > 1 || /\.\d{3}$/.test(cleaned)) {
      return Number(cleaned.replace(/\./g, ''));
    }
  }

  return Number(cleaned);
};

const normalizeDateString = (rawValue: string): string => {
  const value = normalizeWhitespace(rawValue);
  if (!value) {
    return '';
  }

  const isoMatch = value.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  const localMatch = value.match(/\b(\d{1,2})[/. -](\d{1,2})[/. -](\d{2,4})\b/);
  if (localMatch) {
    const day = localMatch[1].padStart(2, '0');
    const month = localMatch[2].padStart(2, '0');
    const year =
      localMatch[3].length === 2 ? `20${localMatch[3].padStart(2, '0')}` : localMatch[3];
    return `${year}-${month}-${day}`;
  }

  return '';
};

const normalizeCurrency = (value: string): Mortgage['currency'] => {
  const normalized = value.toLowerCase();
  if (/[£]|libra|gbp/.test(normalized)) return 'GBP' as Mortgage['currency'];
  if (/[$]|usd|d[oó]lar/.test(normalized)) return 'USD';
  if (/ars|peso argentino/.test(normalized)) return 'ARS';
  return 'EUR';
};

const inferInterestType = (text: string) => {
  const normalized = normalizeTextForMatch(text);
  if (/\bmixt[ao]\b|\bmixed\b/.test(normalized)) {
    return {
      fixedOrVariable: 'variable' as Mortgage['fixedOrVariable'],
      mortgageType: 'Mixed',
    };
  }
  if (/\bvariable\b|\beuribor\b/.test(normalized)) {
    return {
      fixedOrVariable: 'variable' as Mortgage['fixedOrVariable'],
      mortgageType: 'Variable',
    };
  }
  if (/\bfij[ao]\b|\bfixed\b/.test(normalized)) {
    return {
      fixedOrVariable: 'fixed' as Mortgage['fixedOrVariable'],
      mortgageType: 'Fixed',
    };
  }

  return {
    fixedOrVariable: 'fixed' as Mortgage['fixedOrVariable'],
    mortgageType: '',
  };
};

const tokenize = (value: string) =>
  normalizeTextForMatch(value)
    .split(/\s+/)
    .filter((token) => token.length >= 3);

type MortgageImportFieldKey =
  | 'propertyId'
  | 'lenderName'
  | 'referenceNumber'
  | 'principalAmount'
  | 'currency'
  | 'termYears'
  | 'termMonths'
  | 'totalPayments'
  | 'repaymentFrequency'
  | 'interestType'
  | 'initialRate'
  | 'initialRateMonths'
  | 'scenarioChangeDate'
  | 'baseRate'
  | 'initialMonthlyPayment'
  | 'regularMonthlyPayment'
  | 'valuationAmount'
  | 'collateralAddress'
  | 'bonificationMax'
  | 'bonificationItems'
  | 'mandatoryProducts'
  | 'optionalProducts'
  | 'mortgageStartDate';

export type MortgageDocumentFieldStatus =
  | 'found_high_confidence'
  | 'found_low_confidence'
  | 'missing'
  | 'needs_user_confirmation';
export type MortgageDocumentParserProfile = 'spanish-fein' | 'generic-mortgage';

export interface MortgageDocumentExtractedField {
  id: string;
  field: MortgageImportFieldKey;
  label: string;
  value: string;
  normalizedValue: string | number | boolean | string[] | MortgageBonification[] | null;
  confidence: OpportunityFieldExtractionConfidence;
  sourceLabel: string;
  sourceSnippet: string;
  sourceText: string;
  status: MortgageDocumentFieldStatus;
  inferred: boolean;
  reviewMessage?: string;
}

export {
 isMortgageReviewFieldResolved, initializeMortgageReviewFields,
 getMortgageImportRequiredChecks, getConfirmedMortgageImportFields,
 getMortgageImportConfirmationFields,
} from './mortgageReviewState';
export type { MortgageReviewedField } from './mortgageReviewState';

export interface MortgageDocumentAnalysis {
  id: string;
  attachmentId: string;
  fileName: string;
  extractedAt: string;
  extractedText: string;
  parserProfile: MortgageDocumentParserProfile;
  extractedFields: MortgageDocumentExtractedField[];
  linkedPropertyMatch?: {
    propertyId: string;
    propertyName: string;
    address: string;
    score: number;
    confidence: OpportunityFieldExtractionConfidence;
  } | null;
  summary: {
    summary: string;
    missingInformation: string[];
    lowConfidenceFields: string[];
    needsConfirmationFields: string[];
  };
  debug: MortgageImportDebugInfo;
}

interface LinkedPropertyMatch {
  propertyId: string;
  propertyName: string;
  address: string;
  score: number;
  confidence: OpportunityFieldExtractionConfidence;
}

interface RawExtractionHit {
  field: MortgageImportFieldKey;
  rawValue: string;
  sourceLabel: string;
  sourceSnippet: string;
}

interface MortgageImportDebugInfo {
  parserUsed: MortgageDocumentParserProfile;
  matchedSections: Array<{
    key: string;
    title: string;
    matched: boolean;
    preview: string;
  }>;
  rawExtractedFields: RawExtractionHit[];
  mappedFields: Array<{
    field: MortgageImportFieldKey;
    rawValue: string;
    mappedValue: string;
    status: MortgageDocumentFieldStatus;
  }>;
  mappingFailures: Array<{
    field: MortgageImportFieldKey;
    reason: string;
    rawValue?: string;
  }>;
}

const fieldLabels: Record<MortgageImportFieldKey, string> = {
  propertyId: 'Inmueble vinculado',
  lenderName: 'Entidad prestamista',
  referenceNumber: 'Número de operación o referencia',
  principalAmount: 'Capital del préstamo',
  currency: 'Moneda',
  termYears: 'Plazo en años',
  termMonths: 'Plazo en meses',
  totalPayments: 'Número total de cuotas',
  repaymentFrequency: 'Frecuencia de pago',
  interestType: 'Tipo de hipoteca',
  initialRate: 'Tipo de interés inicial',
  initialRateMonths: 'Duración del tipo inicial',
  scenarioChangeDate: 'Fecha de cambio de escenario',
  baseRate: 'Tipo de interés posterior o de referencia',
  initialMonthlyPayment: 'Cuota inicial',
  regularMonthlyPayment: 'Cuota posterior',
  valuationAmount: 'Valor orientativo del inmueble',
  collateralAddress: 'Dirección del inmueble en garantía',
  bonificationMax: 'Bonificación máxima total (puntos)',
  bonificationItems: 'Descuentos de bonificación',
  mandatoryProducts: 'Productos obligatorios',
  optionalProducts: 'Productos opcionales',
  mortgageStartDate: 'Fecha de inicio de la hipoteca',
};

const reviewFieldOrder: MortgageImportFieldKey[] = [
  'propertyId',
  'lenderName',
  'referenceNumber',
  'principalAmount',
  'currency',
  'termYears',
  'termMonths',
  'totalPayments',
  'repaymentFrequency',
  'interestType',
  'initialRate',
  'initialRateMonths',
  'scenarioChangeDate',
  'baseRate',
  'initialMonthlyPayment',
  'regularMonthlyPayment',
  'valuationAmount',
  'collateralAddress',
  'bonificationMax',
  'bonificationItems',
  'mandatoryProducts',
  'optionalProducts',
  'mortgageStartDate',
];

interface SectionDefinition {
  key: string;
  title: string;
  patterns: RegExp[];
}

interface ParsedSection {
  key: string;
  title: string;
  content: string;
}

const sectionDefinitions: SectionDefinition[] = [
  {
    key: 'identity',
    title: 'Document identity',
    patterns: [/ficha europea de informaci[oó]n normalizada/i, /\bfein\b/i, /prestamista|entidad/i],
  },
  {
    key: 'loan',
    title: 'Loan terms',
    patterns: [/importe del prestamo|capital del prestamo|importe total del prestamo/i, /plazo|numero de cuotas/i],
  },
  {
    key: 'rates',
    title: 'Interest rate conditions',
    patterns: [/tipo de interes|tae|tin|periodo inicial|interes variable|interes fijo/i],
  },
  {
    key: 'payments',
    title: 'Payment schedule',
    patterns: [/importe de cada cuota|cuotas|reembolso|amortizacion/i],
  },
  {
    key: 'bonifications',
    title: 'Bonifications and linked products',
    patterns: [/bonificaci[oó]n|productos vinculados|vinculaciones|seguros|nomina/i],
  },
  {
    key: 'collateral',
    title: 'Collateral and valuation',
    patterns: [/tasaci[oó]n|valor de tasaci[oó]n|inmueble|garantia hipotecaria|direccion del inmueble/i],
  },
];

const extractSections = (text: string): ParsedSection[] => {
  const normalizedText = normalizeLineBreaks(text);
  const lines = normalizedText
    .split('\n')
    .map((line) => normalizeWhitespace(line))
    .filter(Boolean);

  const sections = sectionDefinitions.map((definition) => {
    const matchingIndices = lines.reduce<number[]>((indices, line, index) => {
      if (definition.patterns.some((pattern) => pattern.test(line))) {
        indices.push(index);
      }
      return indices;
    }, []);
    const matchingLines = matchingIndices.flatMap((index) =>
      lines.slice(Math.max(0, index - 2), Math.min(lines.length, index + 8))
    );
    const content = matchingLines.join('\n');
    return {
      key: definition.key,
      title: definition.title,
      content,
    };
  });

  return [
    ...sections,
    {
      key: 'full-text',
      title: 'Full document',
      content: normalizedText,
    },
  ];
};

const getSectionContent = (sections: ParsedSection[], key: string) =>
  sections.find((section) => section.key === key)?.content ?? '';

const findSnippet = (text: string, expressions: RegExp[]) => {
  for (const expression of expressions) {
    const match = text.match(expression);
    if (match) {
      const value = normalizeWhitespace(match[1] ?? match[0]);
      return {
        value,
        snippet: normalizeWhitespace(match[0]),
      };
    }
  }

  return null;
};

const findSnippetInSections = (
  sections: ParsedSection[],
  sectionKeys: string[],
  expressions: RegExp[]
) => {
  const preferredSections = sections.filter((candidate) => sectionKeys.includes(candidate.key) && candidate.key !== 'full-text');
  for (const expression of expressions) {
    for (const section of preferredSections) {
      const hit = findSnippet(section.content, [expression]);
      if (hit) return { ...hit, sourceLabel: section.title, sourceText: section.content };
    }
    const fullText = getSectionContent(sections, 'full-text');
    const hit = findSnippet(fullText, [expression]);
    if (hit) return { ...hit, sourceLabel: 'Full document', sourceText: fullText };
  }
  return null;
};

const buildField = (
  field: MortgageImportFieldKey,
  value: string,
  normalizedValue: MortgageDocumentExtractedField['normalizedValue'],
  confidence: OpportunityFieldExtractionConfidence,
  sourceLabel: string,
  sourceSnippet: string,
  sourceText: string,
  status: 'extracted' | 'missing' | 'ambiguous',
  inferred = false,
  reviewMessage?: string
): MortgageDocumentExtractedField => ({
  id: buildId(`mortgage-field-${field}`),
  field,
  label: fieldLabels[field],
  value: typeof normalizedValue === 'number' && !Number.isFinite(normalizedValue) ? 'Por confirmar' : normalizeWhitespace(value),
  normalizedValue: typeof normalizedValue === 'number' && !Number.isFinite(normalizedValue) ? null : normalizedValue,
  confidence,
  sourceLabel,
  sourceSnippet: normalizeWhitespace(sourceSnippet || value),
  sourceText: normalizeDocumentText(sourceText || sourceSnippet || value),
  status: typeof normalizedValue === 'number' && !Number.isFinite(normalizedValue)
    ? 'needs_user_confirmation'
    : toFieldStatus(confidence, status),
  inferred,
  reviewMessage,
});

const buildMissingField = (
  field: MortgageImportFieldKey,
  reviewMessage = 'Missing from document'
): MortgageDocumentExtractedField =>
  buildField(
    field,
    'Missing from document',
    null,
    'low',
    'Document review',
    '',
    '',
    'missing',
    false,
    reviewMessage
  );

const buildAmbiguousField = (
  field: MortgageImportFieldKey,
  value = 'Needs confirmation',
  reviewMessage = 'Needs confirmation'
): MortgageDocumentExtractedField =>
  buildField(
    field,
    value,
    value === 'Needs confirmation' ? null : value,
    'medium',
    'Document review',
    '',
    '',
    'ambiguous',
    true,
    reviewMessage
  );

const detectParserProfile = (text: string, fileName: string): MortgageDocumentParserProfile => {
  const blob = normalizeTextForMatch(`${fileName}\n${text}`);
  if (
    /\bfein\b/.test(blob) ||
    /ficha europea de informacion normalizada/.test(blob) ||
    (/cajasur\b|tin\b|tae\b|prestamista\b|numero de operacion\b|cru\b/.test(blob) &&
      /importe total del prestamo|cuota|tipo de interes|valor de tasacion/.test(blob))
  ) {
    return 'spanish-fein';
  }
  return 'generic-mortgage';
};

const detectPropertyMatch = (
  text: string,
  properties: Property[]
): LinkedPropertyMatch | null => {
  const documentTokens = new Set(tokenize(text));
  let bestMatch: LinkedPropertyMatch | null = null;

  for (const property of properties) {
    const addressCandidates = [property.address, `${property.address} ${property.city}`].filter(Boolean);

    const score = addressCandidates.reduce((bestScore, candidate) => {
      const candidateTokens = tokenize(candidate);
      const addressTokens = candidateTokens.filter(
        (token) =>
          token.length >= 4 &&
          token !== normalizeTextForMatch(property.city) &&
          token !== normalizeTextForMatch(property.country)
      );

      if (addressTokens.length === 0) {
        return bestScore;
      }

      const matchedTokens = addressTokens.filter((token) => documentTokens.has(token)).length;
      return Math.max(bestScore, matchedTokens / addressTokens.length);
    }, 0);

    if (!bestMatch || score > bestMatch.score) {
      bestMatch = {
        propertyId: property.id,
        propertyName: property.name,
        address: property.address,
        score,
        confidence: score >= 0.8 ? 'high' : score >= 0.62 ? 'medium' : 'low',
      };
    }
  }

  const finalMatch = bestMatch;

  if (finalMatch === null || finalMatch.score < 0.62) {
    return null;
  }

  return finalMatch;
};

const dedupeStrings = (values: string[]) => Array.from(new Set(values.map(normalizeWhitespace).filter(Boolean)));

const cleanProductLabel = (value: string) =>
  normalizeWhitespace(
    value
      .replace(/^[•\-–:]+/g, '')
      .replace(/\s*:\s*(?:obtendra|obtendran|bonificacion).*/i, '')
      .replace(/^contratacion de (?:cualquiera de las modalidades del )?/i, '')
      .replace(/\b(obligatorio|obligatoria|required|opcional|optional)\b/gi, '')
      .replace(/\bbonificaci[oó]n\b/gi, '')
      .replace(/\b\d+(?:[.,]\d+)?\s*(?:puntos?|pp|%)\b/gi, '')
  );

const parseBonificationItems = (text: string): {
  bonificationItems: MortgageBonification[];
  mandatoryProducts: string[];
  optionalProducts: string[];
  bonificationMax: number | null;
  needsProductClassification: boolean;
} => {
  const normalizedText = normalizeLineBreaks(text);
  const contractRows = Array.from(normalizedText.matchAll(/(?:^|\n)\s*(\d{1,2})\s+([\s\S]*?)(?=\n\s*\d{1,2}\s+|$)/g));
  if (contractRows.length > 0 && /condiciones de bonificacion/i.test(normalizedText)) {
    const items: MortgageBonification[] = [];
    for (const row of contractRows) {
      const body = row[2];
      // PDF.js merges the product, explanation and rightmost discount on one line.
      // Do not truncate that line before looking for the discount column.
      const labelMatch = body.match(/^([^\n]{2,})/);
      const rateMatch = labelMatch?.[1].match(/(?:^|\s)(\d+(?:[.,]\d+)?)\s*%\s*$/) ?? body.match(/(?:bonificacion|descuento|reduccion)(?:\s+de)?\s*:?\s*\+?(\d+(?:[.,]\d+)?)\s*(?:%|puntos?)/i);
      if (!labelMatch || !rateMatch) continue;
      let label = normalizeWhitespace(labelMatch[1].replace(/\s+\d+[.,]\d+%?$/, ''));
      const points = parseLocalizedNumber(rateMatch[1]);
      if (!label || points === null || !Number.isFinite(points) || points < 0 || points > 2 || !/nomina|pension|seguro|tarjeta|aport|fondo|joven/i.test(label) || /tae|penalizacion|comision|interes nominal/i.test(label)) continue;
      if (row[1] === '1') {
        label = label.split(/\s+[•●]/)[0];
        if (/o\s*$/i.test(label) && /^Autonomos\b/im.test(body)) label += ' Autonomos';
      }
      if (row[1] === '2') label = label.replace(/\s+Seguro Hogar o.*$/i, '');
      if (row[1] === '3') {
        label = label.replace(/\s+Seguro de Vida o Seguro.*$/i, '');
        const continuation = body.match(/^(Vida-Plus o Amortiz\.Protegido)\b/im)?.[1];
        if (continuation && !label.includes(continuation)) label += ` ${continuation}`;
      }
      if (row[1] === '4') {
        label = label.replace(/\s+Seguro de Proteccion de Pagos o.*$/i, '');
        const continuation = body.match(/^(protegido o desempleo)\b/im)?.[1];
        if (continuation && !label.includes(continuation)) label += ` ${continuation}`;
      }
      if (row[1] === '5') label = label.replace(/\s+Seguro Auto CajaSur.*$/i, '');
      if (row[1] === '6') {
        label = label.replace(/\s+La suma de los consumos.*$/i, '');
        const threshold = body.match(/\(>=\s*([\d.,]+)\)/)?.[1];
        if (threshold && !label.includes(threshold)) label += ` (>= ${threshold})`;
      }
      if (row[1] === '7' || row[1] === '8') {
        const threshold = body.match(/(?:aportacion neta mayor o igual a\s*)?(1[.,]200|2[.,]400)/i)?.[1];
        if (threshold) label = `Aport. Planes de Pensiones+Suscripcion fondos inversion (>= ${threshold})`;
      }
      if (row[1] === '10' || row[1] === '11') {
        const threshold = body.match(/(?:30|75)[.,]000,00/i)?.[0];
        if (threshold) label = `Fondos-Planes Pensiones (>= ${threshold})`;
      }
      if (row[1] === '12') label = label.replace(/\s+Todos los prestatarios.*$/i, '');
      if (row[1] === '9') label = label.replace(/\s+Seguro de Salud contratado.*$/i, '');
      if (items.some(item => item.key === `fein-condition-${row[1]}`)) continue;
      items.push({ key: `fein-condition-${row[1]}`, alternativeGroup: /^(7|8)$/.test(row[1]) ? 'annual-contributions' : /^(10|11)$/.test(row[1]) ? 'investment-balances' : undefined, label, selectionConfirmed: false, active: false, available: true, bonusPoints: points, status: 'inactive', notes: null, source: 'fein', feinCategory: 'contractual' });
    }
    const maxMatch = normalizedText.match(/reduccion maxima total posible sera de\s*(\d+(?:[.,]\d+)?)\s*puntos(?:\s+o\s+de\s*(\d+(?:[.,]\d+)?))?/i);
    const max = maxMatch ? parseLocalizedNumber(maxMatch[1]) : null;
    return { bonificationItems: items, mandatoryProducts: [], optionalProducts: [], bonificationMax: max, needsProductClassification: false };
  }
  const lines = normalizedText
    .split('\n')
    .map((line) => normalizeWhitespace(line))
    .filter((line) => /(bonific|segu|nomina|tarjeta|alarma|plan de pensiones|domicili)/i.test(line) && /(?:obtendra|bonificacion|puntos?)/i.test(line) && !/maxim[oa]/i.test(line) && !/^(?:tipo de interes|importe total|interes fijo|el importe total|la tae|tae|bonificaciones acumulativas)/i.test(line));

  const bonificationItems: MortgageBonification[] = [];
  const mandatoryProducts: string[] = [];
  const optionalProducts: string[] = [];
  const classifications = new Map<string, 'mandatory' | 'optional' | 'unclear'>();

  lines.forEach((line, index) => {
    const bonusMatch = line.match(/(?:bonificacion|descuento|reduccion)(?:\s+de)?\s*:?\s*\+?(\d+(?:[.,]\d+)?)\s*(?:puntos?|pp|%)/i) ?? line.match(/(?:obtendra|recibira)[^\n]{0,35}?\+?(\d+(?:[.,]\d+)?)\s*(?:puntos?|pp)/i);
    const bonusPoints = bonusMatch ? parseLocalizedNumber(bonusMatch[1]) : null;
    const productSource = line.split(/\s*:\s*/)[0].split(/\s+(?:obtendr[aá]n?|recibir[aá]n?|bonificaci[oó]n)\b/i)[0];
    const label = cleanProductLabel(productSource);
    if (!label || bonusPoints === null || !Number.isFinite(bonusPoints) || bonusPoints < 0 || bonusPoints > 2) {
      return;
    }

    const isMandatory = /\b(obligatorio|obligatoria|required)\b/i.test(line);
    const isOptional = /\b(opcional|optional)\b/i.test(line);
    const hasDiscount = bonusPoints !== null;

    if (isMandatory) {
      mandatoryProducts.push(label);
    } else if (isOptional) {
      optionalProducts.push(label);
    }

    if (hasDiscount) {
      classifications.set(label.toLowerCase(), isMandatory ? 'mandatory' : isOptional ? 'optional' : 'unclear');
      if (!bonificationItems.some((item) => item.label.toLowerCase() === label.toLowerCase())) {
        const known = recognizeMortgageBonification({ key: '', label });
        bonificationItems.push({
          key: known?.key ?? `imported-bonification-${index + 1}`,
          label,
          selectionConfirmed: false,
          active: false,
          available: true,
          bonusPoints,
          status: 'inactive',
          notes: null,
          source: 'fein',
        });
      }
    }
  });

  const needsProductClassification = bonificationItems.some(
    (item) => classifications.get(item.label.toLowerCase()) === 'unclear'
  );

  const maxBonificationMatch = normalizedText.match(
    /hasta un maximo de\s*\+?(\d+(?:[.,]\d+)?)\s*(?:puntos?|pp|%)/i
  ) ?? normalizedText.match(
    /bonificacion maxima[^.\n\r]{0,60}(\d+(?:[.,]\d+)?)\s*(?:puntos?|pp|%)/i
  );
  const bonificationMax =
    maxBonificationMatch !== null
      ? parseLocalizedNumber(maxBonificationMatch[1])
      : null;

  return {
    bonificationItems,
    mandatoryProducts: dedupeStrings(mandatoryProducts),
    optionalProducts: dedupeStrings(optionalProducts),
    bonificationMax,
    needsProductClassification,
  };
};

export const analyzeMortgageDocument = async (
  file: File,
  attachment: OpportunityAttachment,
  extractedText: string,
  properties: Property[]
): Promise<MortgageDocumentAnalysis> => {
  const normalizedText = normalizeDocumentText(extractedText)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const parserProfile = detectParserProfile(normalizedText, file.name);
  const sections = extractSections(normalizedText);
  const fields = new Map<MortgageImportFieldKey, MortgageDocumentExtractedField>();
  const rawExtractedFields = new Map<MortgageImportFieldKey, RawExtractionHit>();
  const collateralLocations = dedupeStrings(
    Array.from(normalizedText.matchAll(/hipoteca sobre la finca situada en\s+([\s\S]{10,240}?)\s+por un importe de\s+[\d.,]+\s*eur/gi),
      (match) => match[1])
  );
  const hasMultipleCollateralLocations = collateralLocations.length > 1;
  const propertyMatch = hasMultipleCollateralLocations ? null : detectPropertyMatch(normalizedText, properties);

  const setField = (field: MortgageDocumentExtractedField) => {
    fields.set(field.field, field);
  };
  const registerRawHit = (
    field: MortgageImportFieldKey,
    hit: { value: string; sourceLabel: string; snippet: string } | null
  ) => {
    if (!hit) return;
    rawExtractedFields.set(field, {
      field,
      rawValue: hit.value,
      sourceLabel: hit.sourceLabel,
      sourceSnippet: hit.snippet,
    });
  };

  if (propertyMatch?.confidence === 'high') {
    setField(
      buildField(
        'propertyId',
        propertyMatch.propertyName,
        propertyMatch.propertyId,
        'high',
        'Property address match',
        propertyMatch.address,
        propertyMatch.address,
        'extracted',
        true
      )
    );
  }

  const lenderHit = findSnippetInSections(sections, ['identity', 'full-text'], [
    /\b(Cajasur Banco,\s*S\.A\.U\.|Cajasur Banco)\b/i,
    /\b(Banco de Sabadell,\s*S\.A\.|Banco de Sabadell|Banco Sabadell)\b/i,
    /(?:prestamista|entidad|banco|bank|lender)\s*[:\-]?\s*([A-ZÁÉÍÓÚÑ][^\n\r,:]{2,90})/i,
    /(?:prestamista|entidad)\s*(?:\n|\r\n?)\s*([^\n\r]{3,120})/i,
    /\b(Cajasur Banco,\s*S\.A\.U\.|Cajasur Banco|CaixaBank,\s*S\.A\.|CaixaBank|Banco Santander,\s*S\.A\.|Banco Santander|Banco de Sabadell,\s*S\.A\.|Banco de Sabadell|BBVA,\s*S\.A\.|BBVA)\b/i,
    /\b(CaixaBank|Banco Santander|BBVA|Banco Sabadell|ING|Kutxabank|Unicaja|Abanca|Cajamar|EVO Banco)\b/i,
  ]);
  registerRawHit('lenderName', lenderHit);
  if (lenderHit) {
    setField(buildField('lenderName', lenderHit.value, lenderHit.value, 'high', lenderHit.sourceLabel, lenderHit.snippet, lenderHit.sourceText, 'extracted'));
  }

  const referenceCandidate = findSnippetInSections(sections, ['identity', 'loan', 'full-text'], [
    /(?:numero de operacion|n[uú]mero de operaci[oó]n|referencia|expediente|numero de prestamo|n[uú]mero de pr[eé]stamo)\s*[:\-]?\s*([A-Z0-9\/\-]{5,40})/i,
    /(?:n[ºo]\s*operaci[oó]n|referencia|cru)\s*(?:\n|\r\n?)?\s*([A-Z0-9\/\-]{4,40})/i,
  ]);
  const referenceHit = referenceCandidate && /\d/.test(referenceCandidate.value) ? referenceCandidate : null;
  registerRawHit('referenceNumber', referenceHit);
  if (referenceHit) {
    setField(buildField('referenceNumber', referenceHit.value, referenceHit.value, 'high', referenceHit.sourceLabel, referenceHit.snippet, referenceHit.sourceText, 'extracted'));
  }

  const principalHit = findSnippetInSections(sections, ['loan', 'payments', 'full-text'], [
    /importe y moneda del credito por conceder\s*[:\-]?\s*([\d.,]+\s*(?:eur|euro|euros?))/i,
    /importe y moneda del prestamo por conceder\s*[:\-]?\s*([\d.,]+\s*(?:eur|euros?))/i,
    /(?:importe total del prestamo|capital del prestamo|importe del prestamo|principal amount|capital concedido)\s*[:\-]?\s*([€$£]?\s?[\d.,]+)/i,
    /(?:importe total del prestamo|capital del prestamo|importe del prestamo|capital concedido)[^.\n\r]{0,40}([0-9][\d.,]*\s*(?:euro|euros|eur|€))/i,
    /\b([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2}\s*(?:euro|euros|eur|€))\b/i,
  ]);
  registerRawHit('principalAmount', principalHit);
  if (principalHit) {
    setField(buildField('principalAmount', principalHit.value, parseLocalizedNumber(principalHit.value), 'high', principalHit.sourceLabel, principalHit.snippet, principalHit.sourceText, 'extracted'));
  }

  const currencyHit = principalHit ?? findSnippetInSections(sections, ['loan', 'full-text'], [
    /(?:moneda|currency)\s*[:\-]?\s*(euros?|eur|usd|d[oó]lares?|ars|pesos? argentinos?)/i,
  ]);
  registerRawHit('currency', currencyHit);
  if (currencyHit) {
    const normalizedCurrency = normalizeCurrency(currencyHit.value);
    setField(buildField('currency', normalizedCurrency, normalizedCurrency, principalHit ? 'high' : 'medium', currencyHit.sourceLabel, currencyHit.snippet, currencyHit.sourceText, 'extracted', Boolean(principalHit && !/eur|usd|ars/i.test(currencyHit.value))));
  }

  const termYearsHit = findSnippetInSections(sections, ['loan', 'payments', 'full-text'], [
    /duracion del credito\s*[:\-]?\s*(\d{1,2})\s*anos/i,
    /(?:plazo|duraci[oó]n)\s*[:\-]?\s*(\d{1,2})\s*(?:a[nñ]os|years)/i,
  ]);
  registerRawHit('termYears', termYearsHit);
  if (termYearsHit) {
    setField(buildField('termYears', termYearsHit.value, parseLocalizedNumber(termYearsHit.value), 'high', termYearsHit.sourceLabel, termYearsHit.snippet, termYearsHit.sourceText, 'extracted'));
  }

  const termMonthsHit = findSnippetInSections(sections, ['loan', 'payments', 'full-text'], [
    /duracion del prestamo\s*[:\-]?\s*(\d{1,3})\s*meses/i,
    /(?:plazo en meses|duracion en meses)\s*[:\-]?\s*(\d{1,3})/i,
    /(?:plazo(?: del prestamo)?|duracion)(?: total)?\s*[:\-]?\s*(\d{1,3})\s*meses/i,
    /(?:plazo|duracion)[^\n]{0,45}\b(\d{1,3})\s*meses/i,
  ]);
  registerRawHit('termMonths', termMonthsHit);
  if (termMonthsHit) {
    setField(buildField('termMonths', termMonthsHit.value, parseLocalizedNumber(termMonthsHit.value), 'high', termMonthsHit.sourceLabel, termMonthsHit.snippet, termMonthsHit.sourceText, 'extracted'));
  }

  const totalPaymentsHit = findSnippetInSections(sections, ['loan', 'payments', 'full-text'], [
    /(?:numero total de cuotas|numero de pagos|n[uú]mero total de pagos|total payments|total de cuotas)\s*[:\-]?\s*(\d{1,4})/i,
  ]);
  registerRawHit('totalPayments', totalPaymentsHit);
  if (totalPaymentsHit) {
    setField(buildField('totalPayments', totalPaymentsHit.value, parseLocalizedNumber(totalPaymentsHit.value), 'high', totalPaymentsHit.sourceLabel, totalPaymentsHit.snippet, totalPaymentsHit.sourceText, 'extracted'));
  }

  const repaymentHit = findSnippetInSections(sections, ['payments', 'loan', 'full-text'], [
    /periodicidad de reembolso\s*[:\-]?\s*(mensual|trimestral|semestral|semanal|anual)/i,
    /(?:periodicidad(?: de reembolso)?|frecuencia de los pagos|frecuencia de pago|frecuencia|repayment frequency)\s*[:\-]?\s*(mensual|trimestral|semestral|semanal|anual)(?:es)?\b/i,
    /(?:cuotas?|pagos?)\s+(mensuales|mensual|semanales|trimestrales|anuales)/i,
  ]);
  registerRawHit('repaymentFrequency', repaymentHit);
  if (repaymentHit) {
    const frequency = normalizeTextForMatch(repaymentHit.value);
    const normalizedFrequency = frequency.startsWith('mensual') ? 'monthly' : frequency.startsWith('trimestral') ? 'quarterly' : frequency.startsWith('semestral') ? 'semiannual' : frequency.startsWith('semanal') ? 'weekly' : 'yearly';
    setField(buildField('repaymentFrequency', repaymentHit.value, normalizedFrequency, 'high', repaymentHit.sourceLabel, repaymentHit.snippet, repaymentHit.sourceText, 'extracted'));
  }

  const interestTypeHit = findSnippetInSections(sections, ['rates', 'loan', 'full-text'], [
    /clase de tipo de interes aplicable\s*[:\-]?\s*((?:fijo|variable|mixto)(?:\s+bonificable)?)/i,
    /(?:tipo de prestamo|tipo de interes|modalidad)\s*[:\-]?\s*((?:fijo|variable|mixto|fixed|variable|mixed)[^\n\r.]*)/i,
  ]);
  registerRawHit('interestType', interestTypeHit);
  const interestTypeInference = interestTypeHit
    ? inferInterestType(interestTypeHit.value)
    : parserProfile === 'generic-mortgage'
      ? inferInterestType(normalizedText)
      : { fixedOrVariable: 'fixed' as Mortgage['fixedOrVariable'], mortgageType: '' };
  if (interestTypeHit || interestTypeInference.mortgageType) {
    setField(buildField('interestType', interestTypeHit?.value ?? interestTypeInference.mortgageType, interestTypeInference.mortgageType, interestTypeHit ? 'high' : 'medium', interestTypeHit?.sourceLabel ?? 'Document inference', interestTypeHit?.snippet ?? interestTypeInference.mortgageType, interestTypeHit?.sourceText ?? normalizedText, interestTypeHit ? 'extracted' : 'ambiguous', !interestTypeHit));
  }

  const initialRateHit = findSnippetInSections(sections, ['rates', 'payments', 'full-text'], [
    /durante\s+12\s+meses[^,]{0,60},\s*al\s*([\d.,]+)\s*%\s*nominal anual/i,
    /interes fijo inicial del\s*(\d+(?:[.,]\d+)?)\s*(?:%|por ciento)/i,
    /tipo de interes fijo inicial[\s\S]{0,80}?(\d+(?:[.,]\d+)?)\s*(?:%|por ciento)/i,
    /tipo de interes fijo inicial[^\n]{0,50}?(\d+(?:[.,]\d+)?)\s*(?:%|por ciento)/i,
    /tipo de interes del primer periodo[^\n]{0,100}?(\d+(?:[.,]\d+)?)\s*(?:%|por ciento)/i,
    /(?:tipo inicial|tipo deudor fijo inicial|interes inicial|tin inicial|tipo de interes nominal anual durante el periodo inicial|tipo deudor durante el periodo inicial|initial rate)\s*[:\-]?\s*([\d.,]+)\s*%/i,
    /(?:durante(?:\s+el)?\s+periodo inicial[^.\n\r]{0,50})([\d.,]+)\s*%/i,
  ]);
  registerRawHit('initialRate', initialRateHit);
  if (initialRateHit) {
    setField(buildField('initialRate', initialRateHit.value, parseLocalizedNumber(initialRateHit.value), 'high', initialRateHit.sourceLabel, initialRateHit.snippet, initialRateHit.sourceText, 'extracted'));
  }

  const initialRateMonthsHit = findSnippetInSections(sections, ['rates', 'payments', 'full-text'], [
    /durante\s+(\d{1,3})\s+meses\s+contados desde la fecha de formalizacion/i,
    /(?:duracion del periodo inicial|periodo inicial|primeros)\s*[:\-]?\s*(\d{1,3})\s*(?:meses|months)/i,
    /(?:durante(?:\s+los)?\s+primeros)\s*(\d{1,3})\s*(?:meses|months)/i,
  ]);
  registerRawHit('initialRateMonths', initialRateMonthsHit);
  if (initialRateMonthsHit) {
    setField(buildField('initialRateMonths', initialRateMonthsHit.value, parseLocalizedNumber(initialRateMonthsHit.value), 'high', initialRateMonthsHit.sourceLabel, initialRateMonthsHit.snippet, initialRateMonthsHit.sourceText, 'extracted'));
  }

  const scenarioChangeDateHit = findSnippetInSections(sections, ['rates', 'payments', 'full-text'], [
    /(?:cuota|tipo de interes|periodo inicial)[^\n.]{0,150}?(?:hasta|a partir de|desde)\s+(?:el\s+d[iÃ­]a\s+)?(\d{1,2}\s+de\s+[a-zÃ¡Ã©Ã­Ã³Ãº]+\s+de\s+\d{4})/i,
    /(?:fecha de cambio|fecha de revisi[oÃ³]n|change date)\s*[:\-]?\s*(\d{1,2}[/. -]\d{1,2}[/. -]\d{4})/i,
  ]);
  registerRawHit('scenarioChangeDate', scenarioChangeDateHit);
  if (scenarioChangeDateHit) {
    setField(buildField('scenarioChangeDate', scenarioChangeDateHit.value, scenarioChangeDateHit.value, 'high', scenarioChangeDateHit.sourceLabel, scenarioChangeDateHit.snippet, scenarioChangeDateHit.sourceText, 'extracted'));
  }

  const baseRateHit = findSnippetInSections(sections, ['rates', 'full-text'], [
    /resto hasta vencimiento al\s*([\d.,]+)\s*%\s*nominal anual/i,
    /tipo de interes nominal anual a partir del[^\n]{0,45}?([\d.,]+)\s*%/i,
    /tipo de interes fijo sin bonificacion[^\n]{0,60}?(\d+(?:[.,]\d+)?)\s*(?:%|por ciento)/i,
    /tipo fijo maximo[^\n]{0,60}?(\d+(?:[.,]\d+)?)\s*(?:%|por ciento)/i,
    /(?:tipo deudor variable|tipo aplicable despu[eé]s|tipo tras el periodo inicial|tipo de inter[eé]s variable|base rate)\s*[:\-]?\s*([\d.,]+)\s*%/i,
    /(?:euribor[^.\n\r]{0,40}\+\s*[\d.,]+|[\d.,]+\s*%\s+despu[eé]s\s+del\s+periodo\s+inicial)/i,
  ]);
  registerRawHit('baseRate', baseRateHit);
  if (baseRateHit) {
    const numericMatch = baseRateHit.value.match(/(\d+(?:[.,]\d+)?)/);
    const normalizedValue = numericMatch ? parseLocalizedNumber(numericMatch[1]) : baseRateHit.value;
    const maximumRateScenario = normalizeTextForMatch(baseRateHit.snippet).includes('sin bonificacion') || normalizeTextForMatch(baseRateHit.snippet).includes('tipo fijo maximo');
    setField(buildField('baseRate', baseRateHit.value, normalizedValue, typeof normalizedValue === 'number' && !maximumRateScenario ? 'high' : 'medium', baseRateHit.sourceLabel, baseRateHit.snippet, baseRateHit.sourceText, typeof normalizedValue === 'number' && !maximumRateScenario ? 'extracted' : 'ambiguous', false, maximumRateScenario ? 'This is the maximum rate without bonifications; confirm the rate that applies to this mortgage' : undefined));
  }

  const initialPaymentHit = findSnippetInSections(sections, ['payments', 'rates', 'full-text'], [
    /([\d.]+,[\d]{2})\s*euro\s+calculadas durante\s+\d+\s+meses contados desde la fecha de formalizacion/i,
    /importe de cada cuota[^\n]{0,180}?([\d.]+,[\d]{2})\s*euro\s+calculadas durante\s+\d+\s+meses/i,
    /importe de la cuota inicial[^:\n]{0,60}:\s*([\d.,]+)/i,
    /(?:importe de cada cuota durante el periodo inicial|cuota mensual durante el periodo inicial|cuota inicial|primera cuota|initial monthly payment)\s*[:\-]?\s*([€$£]?\s?[\d.,]+)/i,
  ]);
  registerRawHit('initialMonthlyPayment', initialPaymentHit);
  if (initialPaymentHit) {
    setField(buildField('initialMonthlyPayment', initialPaymentHit.value, parseLocalizedNumber(initialPaymentHit.value), 'high', initialPaymentHit.sourceLabel, initialPaymentHit.snippet, initialPaymentHit.sourceText, 'extracted'));
  }

  const regularPaymentHit = findSnippetInSections(sections, ['payments', 'rates', 'full-text'], [
    /([\d.]+,[\d]{2})\s*euro\s+calculadas durante toda la vida del prestamo[^,]{0,50},\s*al tipo fijo\s*[\d.,]+\s*%/i,
    /cuota con amortizacion de capital calculada con el tipo fijo maximo[\s\S]{0,100}?:\s*([\d.,]+)/i,
    /importe de la cuota con amortizacion de capital calculada con el tipo fijo maximo[^:]{0,80}:?\s*([\d.,]+)/i,
    /(?:importe de cada cuota una vez finalizado el periodo inicial|cuota mensual a partir del segundo periodo|cuota mensual a partir del segundo ano|cuota posterior|cuota despu[eé]s del periodo inicial|regular monthly payment)\s*[:\-]?\s*([€$£]?\s?[\d.,]+)/i,
  ]);
  registerRawHit('regularMonthlyPayment', regularPaymentHit);
  if (regularPaymentHit) {
    const sameAsInitial = initialPaymentHit && normalizeWhitespace(initialPaymentHit.value) === normalizeWhitespace(regularPaymentHit.value);
    const maximumRateScenario = normalizeTextForMatch(regularPaymentHit.snippet).includes('tipo fijo maximo');
    const needsConfirmation = Boolean(sameAsInitial || maximumRateScenario);
    setField(buildField('regularMonthlyPayment', regularPaymentHit.value, parseLocalizedNumber(regularPaymentHit.value), needsConfirmation ? 'medium' : 'high', regularPaymentHit.sourceLabel, regularPaymentHit.snippet, regularPaymentHit.sourceText, needsConfirmation ? 'ambiguous' : 'extracted', false, sameAsInitial ? 'Needs confirmation if the same payment applies after the initial period' : maximumRateScenario ? 'Payment shown for the maximum unbonified rate; confirm the applicable ongoing payment' : undefined));
  }

  const valuationHit = findSnippetInSections(sections, ['collateral', 'full-text'], [
    /valor del bien inmueble a hipotecar[^:\n]{0,80}hipotesis[\s\S]{0,220}?([\d.]+,[\d]{2})\s*eur/i,
    /valor del inmueble que se ha tomado como hipotesis[\s\S]{0,200}?(\d{1,3}(?:\.\d{3})*,\d{2})\s*eur/i,
    /(?:valor de tasaci[oó]n|importe de tasaci[oó]n|valuation amount)\s*[:\-]?\s*([€$£]?\s?[\d.,]+)/i,
  ]);
  registerRawHit('valuationAmount', valuationHit);
  if (valuationHit) {
    const hypotheticalValue = normalizeTextForMatch(valuationHit.snippet).includes('hipotesis');
    setField(buildField('valuationAmount', valuationHit.value, parseLocalizedNumber(valuationHit.value), hypotheticalValue ? 'medium' : 'high', valuationHit.sourceLabel, valuationHit.snippet, valuationHit.sourceText, hypotheticalValue ? 'ambiguous' : 'extracted', hypotheticalValue, hypotheticalValue ? 'FEIN uses this as an assumed property value, not a formal appraisal. Keep it as a hypothetical reference.' : undefined));
  }

  const addressHit = findSnippetInSections(sections, ['collateral', 'identity', 'full-text'], [
    /hipoteca sobre la finca situada en\s+([\s\S]{10,240}?)\s+por un importe de\s+[\d.,]+\s*eur/i,
    /garantia hipotecaria\s*[:\-]?\s*([^\n\r]{10,200})/i,
    /(?:direccion del inmueble|domicilio de la garantia|inmueble hipotecado|collateral address)\s*[:\-]?\s*([^\n\r]{10,160})/i,
  ]);
  registerRawHit('collateralAddress', addressHit);
  if (addressHit) {
    const collateralAddresses = Array.from(addressHit.sourceText.matchAll(/hipoteca sobre la finca situada en\s+([\s\S]{10,240}?)\s+por un importe de\s+[\d.,]+\s*eur/gi), (match) => normalizeWhitespace(match[1]));
    const address = collateralAddresses.length ? dedupeStrings(collateralAddresses).join('; ') : addressHit.value;
    setField(buildField('collateralAddress', address, address, 'high', addressHit.sourceLabel, addressHit.snippet, addressHit.sourceText, 'extracted'));
  }

  const startDateHit = findSnippetInSections(sections, ['identity', 'loan', 'full-text'], [
    /(?:fecha de firma|fecha prevista de firma|fecha de formalizacion|start date)\s*[:\-]?\s*([0-9./ -]{8,10})/i,
  ]);
  registerRawHit('mortgageStartDate', startDateHit);
  if (startDateHit) {
    const normalizedDate = normalizeDateString(startDateHit.value);
    setField(buildField('mortgageStartDate', normalizedDate || startDateHit.value, normalizedDate || startDateHit.value, normalizedDate ? 'medium' : 'low', startDateHit.sourceLabel, startDateHit.snippet, startDateHit.sourceText, normalizedDate ? 'extracted' : 'ambiguous'));
  }

  const bonificationHeader = normalizedText.search(/(?:^|\n)condiciones de bonificacion\s*(?:\n|$)/i);
  const feinBonificationTail = bonificationHeader >= 0 ? normalizedText.slice(bonificationHeader) : '';
  const nextFeinSection = feinBonificationTail.search(/\n\s*9\.\s*reembolso anticipado/i);
  const bonificationText = bonificationHeader >= 0
    ? feinBonificationTail.slice(0, nextFeinSection >= 0 ? nextFeinSection : 12000)
    : getSectionContent(sections, 'bonifications');
  const bonificationSummary = parseBonificationItems(bonificationText);
  const proposalStart = normalizedText.search(/productos?\s*\/\s*servicios/i);
  const proposalEnd = proposalStart >= 0 ? normalizedText.slice(proposalStart).search(/la informacion correspondiente al coste/i) : -1;
  const proposalText = proposalStart >= 0 ? normalizedText.slice(proposalStart, Math.min(proposalEnd >= 0 ? proposalStart + proposalEnd : proposalStart + 5000, bonificationHeader > proposalStart ? bonificationHeader : normalizedText.length)) : '';
  const offeredConditions: MortgageBonification[] = [
    ['nomina-pension-prestacion-autonomos', /nomina-pension-prestacion o autonomos/i],
    ['seguro hogar', /seguro hogar/i],
    ['seguro vida', /seguro de vida/i],
    ['consumo tarjetas', /consumo tarjetas credito/i],
    ['planes 1200', /planes de pensiones\+suscripcion fondos inversion \(>= 1\.200/i],
    ['planes 2400', /planes de pensiones\+suscripcion fondos inversion \(>= 2\.400/i],
    ['bonificacion joven', /bonificacion joven/i],
  ].flatMap(([label, pattern]) => typeof pattern === 'object' && pattern.test(proposalText) &&
    // When the PDF contains selection marks, only marked product rows are offered.
    (!/[√✓✔]/.test(proposalText) || proposalText.split('\n').some(line => /[√✓✔]/.test(line) && pattern.test(line))) ? [{
    key: `proposal-${String(label)}`, label: String(label), selectionConfirmed: false, active: false, available: false,
    bonusPoints: null, status: 'inactive' as const, notes: null, source: 'fein' as const, feinCategory: 'combined-offered' as const,
  }] : []);
  bonificationSummary.bonificationItems.push(...offeredConditions);
  if (bonificationSummary.bonificationItems.length > 0) {
    setField(buildField('bonificationItems', bonificationSummary.bonificationItems.map((item) => item.label).join('\n'), bonificationSummary.bonificationItems, 'medium', 'Bonifications and linked products', 'Contractual conditions and proposal products are listed separately; no discounts were assumed active', `${bonificationText}\n\nPRODUCTOS COMBINADOS/OFRECIDOS (propuesta)\n${proposalText}`, 'extracted', false, 'Products with a stated rate discount; proposal products are shown separately and are not confirmed as contracted'));
  }
  if (bonificationSummary.bonificationItems.length > 0) {
    for (const [field, products, category] of [
      ['mandatoryProducts', bonificationSummary.mandatoryProducts, 'mandatory'] as const,
      ['optionalProducts', bonificationSummary.optionalProducts, 'optional'] as const,
    ]) {
      if (bonificationSummary.needsProductClassification) {
        const classificationMessage = `The FEIN does not clearly state which rate-discount products are ${category}. Review each product and enter only those explicitly identified as ${category}.`;
        setField(buildField(field, products.join('\n') || 'Needs confirmation', products.length > 0 ? products : null, 'medium', 'Bonifications and linked products', products.join(', '), bonificationText, 'ambiguous', false, classificationMessage));
      } else {
        setField(buildField(field, products.join('\n') || `No ${category} products explicitly listed`, products, 'high', 'Bonifications and linked products', products.join(', '), bonificationText, 'extracted'));
      }
    }
  }
  if (bonificationSummary.bonificationMax !== null) {
    const hasExplicitMaximum = /reduccion maxima total posible sera de\s*\d+(?:[.,]\d+)?\s*puntos/i.test(bonificationText) || /hasta un maximo de\s*\+?\d+(?:[.,]\d+)?\s*(?:puntos?|pp|%)/i.test(bonificationText);
    const ageLimit = /reduccion maxima total posible sera de\s*1,10 puntos o de\s*1,00 puntos/i.test(bonificationText) ? 'Contractual cap is 1.10 pp, or 1.00 pp from the date any borrower reaches age 35.' : undefined;
    setField(buildField('bonificationMax', String(bonificationSummary.bonificationMax), bonificationSummary.bonificationMax, hasExplicitMaximum ? 'high' : 'medium', 'Bonifications and linked products', `${bonificationSummary.bonificationMax.toFixed(2)} pp`, bonificationText, ageLimit ? 'ambiguous' : 'extracted', !hasExplicitMaximum, ageLimit ?? (hasExplicitMaximum ? undefined : 'Maximum is estimated from the sum of listed discounts; confirm it against the FEIN')));
  }

  if (propertyMatch?.confidence !== 'high') {
    setField(propertyMatch ? buildField('propertyId', propertyMatch.propertyName, propertyMatch.propertyId, 'medium', 'Property address match', propertyMatch.address, propertyMatch.address, 'ambiguous', true, 'Address match looks close, but needs confirmation before linking the mortgage') : buildMissingField('propertyId', hasMultipleCollateralLocations ? 'Document lists multiple collateral properties; choose the linked property manually' : 'Select the property manually because no strong address match was found'));
  }

  reviewFieldOrder.forEach((fieldKey) => {
    if (fields.has(fieldKey)) return;

    switch (fieldKey) {
      case 'referenceNumber':
      case 'valuationAmount':
      case 'mortgageStartDate':
      case 'scenarioChangeDate':
        fields.set(fieldKey, buildMissingField(fieldKey));
        break;
      case 'initialRateMonths':
      case 'baseRate':
      case 'regularMonthlyPayment':
      case 'bonificationMax':
      case 'bonificationItems':
      case 'mandatoryProducts':
      case 'optionalProducts':
        fields.set(fieldKey, buildAmbiguousField(fieldKey));
        break;
      default:
        fields.set(fieldKey, buildMissingField(fieldKey));
        break;
    }
  });

  const extractedFields = reviewFieldOrder
    .map((fieldKey) => fields.get(fieldKey))
    .filter((field): field is MortgageDocumentExtractedField => Boolean(field));
  const debug: MortgageImportDebugInfo = {
    parserUsed: parserProfile,
    matchedSections: sections
      .filter((section) => section.key !== 'full-text')
      .map((section) => ({
        key: section.key,
        title: section.title,
        matched: section.content.length > 0,
        preview: section.content.slice(0, 180),
      })),
    rawExtractedFields: Array.from(rawExtractedFields.values()),
    mappedFields: extractedFields.map((field) => ({
      field: field.field,
      rawValue: rawExtractedFields.get(field.field)?.rawValue ?? '',
      mappedValue:
        field.normalizedValue === null
          ? ''
          : Array.isArray(field.normalizedValue)
          ? field.normalizedValue
              .map((item) => (typeof item === 'string' ? item : item.label))
              .join(', ')
          : String(field.normalizedValue),
      status: field.status,
    })),
    mappingFailures: reviewFieldOrder
      .filter((fieldKey) => rawExtractedFields.has(fieldKey) && !fields.has(fieldKey))
      .map((fieldKey) => ({
        field: fieldKey,
        reason: 'Raw extraction succeeded but field mapping did not produce a review field',
        rawValue: rawExtractedFields.get(fieldKey)?.rawValue,
      })),
  };

  return {
    id: buildId('mortgage-analysis'),
    attachmentId: attachment.id,
    fileName: file.name,
    extractedAt: new Date().toISOString(),
    extractedText,
    parserProfile,
    extractedFields,
    linkedPropertyMatch: propertyMatch,
    summary: {
      summary:
        parserProfile === 'spanish-fein'
          ? `Spanish FEIN parser reviewed ${file.name} and prepared a mortgage draft for confirmation before save.`
          : `Mortgage document parser reviewed ${file.name} and prepared a mortgage draft for confirmation before save.`,
      missingInformation: extractedFields.filter((field) => field.status === 'missing').map((field) => field.label),
      lowConfidenceFields: extractedFields.filter((field) => field.confidence === 'low').map((field) => field.label),
      needsConfirmationFields: extractedFields.filter((field) => field.status === 'needs_user_confirmation').map((field) => field.label),
    },
    debug,
  };
};

export const createEmptyMortgage = (
  properties: Property[],
  overrides: Partial<Mortgage> = {}
): Mortgage => {
  const property = properties.find((item) => item.id === overrides.propertyId) ?? properties[0];

  return {
    id: overrides.id ?? buildId('mortgage'),
    propertyId: overrides.propertyId ?? property?.id ?? '',
    currency: overrides.currency ?? property?.currency ?? 'EUR',
    lenderName: overrides.lenderName ?? '',
    referenceNumber: overrides.referenceNumber ?? null,
    originalLoanAmount: overrides.originalLoanAmount ?? 0,
    currentBalance: overrides.currentBalance ?? overrides.originalLoanAmount ?? 0,
    currentBalanceEstimated: overrides.currentBalanceEstimated ?? false,
    interestRate: overrides.interestRate ?? 0,
    mortgageTermYears: overrides.mortgageTermYears ?? 0,
    mortgageTermMonths: overrides.mortgageTermMonths,
    totalPayments: overrides.totalPayments ?? null,
    repaymentFrequency: overrides.repaymentFrequency ?? 'monthly',
    monthlyMortgagePayment: overrides.monthlyMortgagePayment ?? 0,
    initialMonthlyPayment: overrides.initialMonthlyPayment ?? null,
    regularMonthlyPayment: overrides.regularMonthlyPayment ?? null,
    mortgageStartDate: overrides.mortgageStartDate ?? new Date().toISOString().split('T')[0],
    fixedOrVariable: overrides.fixedOrVariable ?? 'fixed',
    mortgageType: overrides.mortgageType ?? 'Fixed',
    initialInterestRate: overrides.initialInterestRate ?? null,
    initialRateMonths: overrides.initialRateMonths ?? null,
    baseInterestRate: overrides.baseInterestRate ?? null,
    currentInterestRate: overrides.currentInterestRate ?? null,
    maxBonifiedRate: overrides.maxBonifiedRate ?? null,
    maxTotalBonificationPoints: overrides.maxTotalBonificationPoints ?? null,
    valuationAmount: overrides.valuationAmount ?? null,
    collateralAddress: overrides.collateralAddress ?? null,
    openingFees: overrides.openingFees ?? null,
    valuationFee: overrides.valuationFee ?? null,
    brokerFee: overrides.brokerFee ?? null,
    insuranceRequirements: overrides.insuranceRequirements ?? null,
    payrollBonificationConditions: overrides.payrollBonificationConditions ?? null,
    rateNotes: overrides.rateNotes ?? '',
    availableBonifications: overrides.availableBonifications ?? [],
    activeBonifications: overrides.activeBonifications ?? [],
    mandatoryProducts: overrides.mandatoryProducts ?? [],
    optionalProducts: overrides.optionalProducts ?? [],
    importProfile: overrides.importProfile ?? null,
    notes: overrides.notes ?? '',
  };
};

export const applyMortgageDocumentAnalysis = (
  analysis: MortgageDocumentAnalysis,
  properties: Property[],
  currentMortgage?: Mortgage
): Mortgage => {
  const base = currentMortgage ?? createEmptyMortgage(properties);
  const getField = (field: MortgageImportFieldKey) =>
    analysis.extractedFields.find((item) => item.field === field);

  const lenderName = getField('lenderName');
  const referenceNumber = getField('referenceNumber');
  const propertyId = getField('propertyId');
  const principalAmount = getField('principalAmount');
  const currency = getField('currency');
  const termYears = getField('termYears');
  const termMonths = getField('termMonths');
  const totalPayments = getField('totalPayments');
  const repaymentFrequency = getField('repaymentFrequency');
  const interestType = getField('interestType');
  const initialRate = getField('initialRate');
  const initialRateMonths = getField('initialRateMonths');
  const baseRate = getField('baseRate');
  const initialMonthlyPayment = getField('initialMonthlyPayment');
  const regularMonthlyPayment = getField('regularMonthlyPayment');
  const valuationAmount = getField('valuationAmount');
  const collateralAddress = getField('collateralAddress');
  const bonificationMax = getField('bonificationMax');
  const bonificationItems = getField('bonificationItems');
  const mandatoryProducts = getField('mandatoryProducts');
  const optionalProducts = getField('optionalProducts');
  const mortgageStartDate = getField('mortgageStartDate');

  const interestTypeDetails = inferInterestType(String(interestType?.normalizedValue ?? interestType?.value ?? ''));
  const normalizedPropertyId =
    typeof propertyId?.normalizedValue === 'string' ? propertyId.normalizedValue : base.propertyId;
  const linkedProperty = properties.find((property) => property.id === normalizedPropertyId);
  const finiteNumber = (field?: MortgageDocumentExtractedField) => typeof field?.normalizedValue === 'number' && Number.isFinite(field.normalizedValue) ? field.normalizedValue : null;
  const normalizedPrincipal = finiteNumber(principalAmount) ?? base.originalLoanAmount;
  const normalizedInitialRate =
    finiteNumber(initialRate);
  const normalizedBaseRate =
    finiteNumber(baseRate);
  const normalizedInitialPayment =
    finiteNumber(initialMonthlyPayment);
  const normalizedRegularPayment =
    finiteNumber(regularMonthlyPayment);
  const normalizedCurrentBalance = base.currentBalance > 0 ? base.currentBalance : normalizedPrincipal;
  const totalMonths = finiteNumber(totalPayments) ?? finiteNumber(termMonths) ??
    (finiteNumber(termYears) !== null ? finiteNumber(termYears)! * 12 : null) ?? base.mortgageTermMonths;
  const selectedMonthlyPayment =
    normalizedInitialPayment ?? normalizedRegularPayment ?? base.monthlyMortgagePayment ?? 0;
  const normalizedMaxBonification = finiteNumber(bonificationMax);
  const normalizedBonificationItems = Array.isArray(bonificationItems?.normalizedValue)
    ? (bonificationItems.normalizedValue as MortgageBonification[]).map((item) => ({
        ...item,
        bonusPoints: typeof item.bonusPoints === 'number' && Number.isFinite(item.bonusPoints) ? item.bonusPoints : null,
        active: item.available !== false && item.selectionConfirmed === true && item.active,
      }))
    : [];
  const normalizedMandatoryProducts = Array.isArray(mandatoryProducts?.normalizedValue)
    ? (mandatoryProducts.normalizedValue as string[])
    : [];
  const normalizedOptionalProducts = Array.isArray(optionalProducts?.normalizedValue)
    ? (optionalProducts.normalizedValue as string[])
    : [];

  return {
    ...base,
    propertyId: normalizedPropertyId,
    currency:
      (typeof currency?.normalizedValue === 'string'
        ? (currency.normalizedValue as Mortgage['currency'])
        : undefined) ??
      linkedProperty?.currency ??
      base.currency,
    lenderName: String(lenderName?.normalizedValue ?? lenderName?.value ?? base.lenderName),
    referenceNumber:
      typeof referenceNumber?.normalizedValue === 'string'
        ? referenceNumber.normalizedValue
        : referenceNumber?.value ?? base.referenceNumber ?? null,
    originalLoanAmount: normalizedPrincipal,
    currentBalance: normalizedCurrentBalance,
    currentBalanceEstimated: !(base.currentBalance > 0),
    interestRate: normalizedInitialRate ?? normalizedBaseRate ?? base.interestRate,
    mortgageTermYears:
      finiteNumber(termYears) !== null
        ? finiteNumber(termYears)!
        : totalMonths
        ? Math.max(Math.round(totalMonths / 12), 0)
        : base.mortgageTermYears,
    mortgageTermMonths: typeof totalMonths === 'number' ? totalMonths : base.mortgageTermMonths,
    totalPayments:
      finiteNumber(totalPayments) !== null
        ? finiteNumber(totalPayments)!
        : typeof totalMonths === 'number'
        ? totalMonths
        : base.totalPayments ?? null,
    repaymentFrequency:
      typeof repaymentFrequency?.normalizedValue === 'string'
        ? repaymentFrequency.normalizedValue
        : base.repaymentFrequency ?? 'monthly',
    monthlyMortgagePayment: selectedMonthlyPayment,
    initialMonthlyPayment: normalizedInitialPayment,
    // A bonifiable FEIN payment is a scenario until the later period is recalculated.
    regularMonthlyPayment: normalizedBonificationItems.length > 0 ? null : normalizedRegularPayment ?? selectedMonthlyPayment,
    mortgageStartDate:
      typeof mortgageStartDate?.normalizedValue === 'string'
        ? mortgageStartDate.normalizedValue
        : currentMortgage?.mortgageStartDate ?? '',
    fixedOrVariable: interestTypeDetails.fixedOrVariable,
    mortgageType: interestType?.value || interestTypeDetails.mortgageType || base.mortgageType || 'Fixed',
    initialInterestRate: normalizedInitialRate,
    initialRateMonths:
      finiteNumber(initialRateMonths) !== null
        ? finiteNumber(initialRateMonths)!
        : base.initialRateMonths ?? null,
    baseInterestRate: normalizedBaseRate,
    currentInterestRate: normalizedInitialRate ?? normalizedBaseRate ?? base.currentInterestRate,
    maxBonifiedRate:
      normalizedBaseRate !== null && normalizedMaxBonification !== null
        ? Math.max(normalizedBaseRate - normalizedMaxBonification, 0)
        : base.maxBonifiedRate,
    maxTotalBonificationPoints: normalizedMaxBonification,
    valuationAmount:
      valuationAmount?.status !== 'needs_user_confirmation' && finiteNumber(valuationAmount) !== null
        ? finiteNumber(valuationAmount)!
        : base.valuationAmount ?? null,
    collateralAddress:
      typeof collateralAddress?.normalizedValue === 'string'
        ? collateralAddress.normalizedValue
        : collateralAddress?.value ?? base.collateralAddress ?? null,
    rateNotes: [
      base.rateNotes,
      analysis.parserProfile === 'spanish-fein'
        ? 'Imported from FEIN review. Active bonifications were not assumed automatically.'
        : '',
    ]
      .filter(Boolean)
      .join(' '),
    availableBonifications:
      normalizedBonificationItems.length > 0
        ? normalizedBonificationItems.map((item) => ({
            ...item,
            active: item.selectionConfirmed === true && item.active,
            available: item.available !== false,
            status: item.selectionConfirmed === true && item.active ? 'active' : 'inactive',
            source: item.source ?? 'fein',
          }))
        : base.availableBonifications,
    activeBonifications: normalizedBonificationItems.filter(item => item.available !== false && item.selectionConfirmed === true && item.active),
    mandatoryProducts:
      normalizedMandatoryProducts.length > 0 ? normalizedMandatoryProducts : base.mandatoryProducts ?? [],
    optionalProducts:
      normalizedOptionalProducts.length > 0 ? normalizedOptionalProducts : base.optionalProducts ?? [],
    importProfile: analysis.parserProfile,
    notes: [
      base.notes,
      referenceNumber?.value ? `Reference: ${referenceNumber.value}` : '',
      collateralAddress?.value ? `Collateral address: ${collateralAddress.value}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  };
};
