import type { StationMaster } from '../types';

export interface ParsedListing {
  title?: string;
  address?: string;
  rentYen?: number;
  managementFeeYen?: number;
  layout?: string;
  areaSqm?: number;
  ageYears?: number;
  stationId?: string;
  listedWalkMin?: number;
  addressPrecision?: 'exact' | 'chome';
  matchedFields: string[];
}

/**
 * SUUMO / LIFULL HOME'S / at home 等の物件詳細ページからコピペしたテキストを
 * 構造化データに抽出するクライアントサイド・パーサー。
 * 無断スクレイピングをせずに、個人利用〜一般化（拡張機能/ブックマークレット）へ繋げるための核。
 */
export function parseListingText(
  rawText: string,
  stations: StationMaster[]
): ParsedListing {
  const text = rawText.replace(/\u3000/g, ' ').replace(/\r\n/g, '\n');
  const result: ParsedListing = { matchedFields: [] };

  // 1. 家賃（例: 12.5万円 / 12万5000円 / 賃料 128,000円）
  const rentManMatch = text.match(/(?:賃料|家賃)?\s*(\d{1,2}(?:\.\d{1,2})?)\s*万円/);
  const rentYenMatch = text.match(/(?:賃料|家賃)\s*[:：]?\s*([\d,]{5,7})\s*円/);
  if (rentManMatch) {
    result.rentYen = Math.round(parseFloat(rentManMatch[1]) * 10000);
    result.matchedFields.push('家賃');
  } else if (rentYenMatch) {
    result.rentYen = parseInt(rentYenMatch[1].replace(/,/g, ''), 10);
    result.matchedFields.push('家賃');
  }

  // 2. 管理費・共益費（例: 管理費 8000円 / 共益費 1.2万円）
  const mgmtYenMatch = text.match(/(?:管理費|共益費|管理費・共益費)\s*[:：]?\s*([\d,]{3,6})\s*円/);
  const mgmtManMatch = text.match(/(?:管理費|共益費|管理費・共益費)\s*[:：]?\s*(\d(?:\.\d{1,2})?)\s*万円/);
  if (mgmtYenMatch) {
    result.managementFeeYen = parseInt(mgmtYenMatch[1].replace(/,/g, ''), 10);
    result.matchedFields.push('管理費');
  } else if (mgmtManMatch) {
    result.managementFeeYen = Math.round(parseFloat(mgmtManMatch[1]) * 10000);
    result.matchedFields.push('管理費');
  }

  // 3. 間取り（1R / 1K / 1DK / 1LDK / 2K / 2DK / 2LDK 等）
  const layoutMatch = text.match(/\b([1-4](?:R|K|DK|LDK))\b/i);
  if (layoutMatch) {
    result.layout = layoutMatch[1].toUpperCase();
    result.matchedFields.push('間取り');
  }

  // 4. 専有面積（例: 25.4m2 / 25.4㎡）
  const areaMatch = text.match(/(\d{2,3}(?:\.\d{1,2})?)\s*(?:㎡|m2|m²)/i);
  if (areaMatch) {
    result.areaSqm = parseFloat(areaMatch[1]);
    result.matchedFields.push('面積');
  }

  // 5. 築年数（新築 / 築8年）
  if (/新築/.test(text)) {
    result.ageYears = 0;
    result.matchedFields.push('築年数');
  } else {
    const ageMatch = text.match(/築\s*(\d{1,2})\s*年/);
    if (ageMatch) {
      result.ageYears = parseInt(ageMatch[1], 10);
      result.matchedFields.push('築年数');
    }
  }

  // 6. 住所（東京都 / 神奈川県 / 埼玉県 / 千葉県 から始まる行）
  const addrMatch = text.match(/((?:東京都|神奈川県|埼玉県|千葉県)[^\n\s、。]{4,35})/);
  if (addrMatch) {
    result.address = addrMatch[1].trim();
    result.matchedFields.push('住所');
    // 番地・号まで含まれているかを簡易判定
    result.addressPrecision = /\d+[-−丁目番]/.test(result.address) && /\d+[-−]\d+/.test(result.address)
      ? 'exact'
      : 'chome';
  }

  // 7. 最寄駅 & 公称徒歩分（駅マスタに一致する駅名＋徒歩◯分）
  for (const st of stations) {
    const stRegex = new RegExp(`${st.name}(?:駅)?[^\\n]{0,18}?歩\\s*(\\d{1,2})\\s*分`);
    const m = text.match(stRegex);
    if (m) {
      result.stationId = st.id;
      result.listedWalkMin = parseInt(m[1], 10);
      result.matchedFields.push(`最寄駅(${st.name})`);
      result.matchedFields.push('徒歩分');
      break;
    }
  }
  if (!result.listedWalkMin) {
    const walkOnly = text.match(/徒歩?\s*(\d{1,2})\s*分/);
    if (walkOnly) {
      result.listedWalkMin = parseInt(walkOnly[1], 10);
      result.matchedFields.push('徒歩分');
    }
  }

  // 8. 物件名（先頭の短い非空行を候補に）
  const firstLine = text
    .split('\n')
    .map((l) => l.trim())
    .find(
      (l) =>
        l.length >= 3 &&
        l.length <= 40 &&
        !/^(?:東京都|神奈川県|賃料|家賃|管理費|築|専有面積)/.test(l)
    );
  if (firstLine) {
    result.title = firstLine;
    result.matchedFields.push('物件名(候補)');
  }

  return result;
}
