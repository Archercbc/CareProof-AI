import type { AuthorizedSnapshot } from './access.js';
import {
  CLINICAL_FOCUS_KEYS,
  INDICATOR_STATUS_LABELS,
  type ClinicalFocusKey,
  type ClinicalIndicatorCard,
  type ClinicalIndicatorKey,
  type ClinicalIndicatorReport,
  type ClinicalMetricEvidence,
  type DailyLifeBenefit,
  type IndicatorStatus,
  type MedicationContext,
} from './clinical.js';
import type { Baseline, Session } from './demo.js';
import { assessRisk } from './risk.js';
import { buildMedicationContext, round1, shiftIsoDate } from './medications.js';

export const CLINICAL_INDICATOR_DISCLAIMER =
  '本報告之臨床指標切點與生活功能對照皆為公開衛教與篩檢參考（非醫療診斷），缺少之量測項目不補值，實際診斷與治療請由主治醫師評估。';

function maxDate(dates: string[]): string | null {
  let latest: string | null = null;
  for (const date of dates) {
    if (latest === null || date > latest) latest = date;
  }
  return latest;
}

function deltaOf(baseline: number | null, current: number | null): {
  delta: number | null;
  deltaDirection: ClinicalMetricEvidence['deltaDirection'];
} {
  if (baseline === null || current === null) {
    return { delta: null, deltaDirection: 'unknown' };
  }
  const diff = round1(current - baseline);
  return {
    delta: diff,
    deltaDirection: diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat',
  };
}

function normalizeFocus(focus?: ClinicalFocusKey[]): ClinicalFocusKey[] {
  if (!focus) return [...CLINICAL_FOCUS_KEYS];
  const validSet = new Set<ClinicalFocusKey>(CLINICAL_FOCUS_KEYS);
  const unique: ClinicalFocusKey[] = [];
  for (const key of focus) {
    if (validSet.has(key) && !unique.includes(key)) unique.push(key);
  }
  return unique;
}

function sortBaselinesAsc(baselines: Baseline[]): Baseline[] {
  return [...baselines].sort((a, b) => a.date.localeCompare(b.date));
}

function sortSessionsAsc(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => `${a.date}T${a.time}`.localeCompare(`${b.date}T${b.time}`));
}

function sortSessionsDesc(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => `${b.date}T${b.time}`.localeCompare(`${a.date}T${a.time}`));
}

function medicationLinkForIndicator(
  indicator: ClinicalIndicatorKey,
  medContext: MedicationContext | null,
): { linkedMedicationIds: string[]; medicationNote: string | null } {
  if (!medContext || !medContext.medicationsAuthorized) {
    return { linkedMedicationIds: [], medicationNote: null };
  }
  const linked = medContext.activeMedications.filter((item) => item.linkedIndicators.includes(indicator));
  if (linked.length === 0) {
    return { linkedMedicationIds: [], medicationNote: null };
  }
  const labels = linked.map((item) => (item.masked ? item.categoryLabel : item.name)).join('、');
  const firstGuidance = linked[0].exerciseGuidance;
  return {
    linkedMedicationIds: linked.map((item) => item.id),
    medicationNote: `關聯用藥（${labels}）：${firstGuidance}`,
  };
}

function sarcopeniaLifeBenefit(status: IndicatorStatus): DailyLifeBenefit {
  if (status === 'improving') {
    return {
      headline: '上下肢肌力進步中，日常起身與提物會更有安全感',
      activities: [
        '提買菜袋、開瓶蓋與擰毛巾較不費力',
        '從餐椅或馬桶站起時較不需依賴扶手支撐',
        '上下階梯與轉身步伐更穩、有助降低跌倒風險',
      ],
      encouragementPrompt: '您的手部握力與下肢起身力氣都在變好，繼續保持規律練習，日常拿東西和站起來會越來越輕鬆！',
      caregiverWatchTip: '下次訪視可觀察長輩從椅子起身是否更流暢、手部提物是否穩定，並鼓勵維持既有阻力。',
    };
  }
  if (status === 'attention') {
    return {
      headline: '肌力指標偏低，建議回診評估並循序強化下肢與握力',
      activities: [
        '強化下肢肌力有助從低椅、床緣與馬桶安全站起',
        '維持握力有助抓穩扶手、餐具與日常拿取物品',
        '循序練肌力能減少走路拖步與居家跌倒風險',
      ],
      encouragementPrompt: '別急著加重量，每一次坐站與溫和肌力練習都在幫雙腳打底，我們一起穩穩累積力氣。',
      caregiverWatchTip: '訪視時留意長輩起身是否需要雙手撐扶、步伐是否變慢，並協助確認居家防滑與扶手安全。',
    };
  }
  if (status === 'stable') {
    return {
      headline: '目前肌力表現平穩，持續練習可維持日常自理能力',
      activities: [
        '維持下肢肌力有助穩健步行與自行如廁起身',
        '保持上肢力量能獨立完成穿衣、提物與簡單家務',
      ],
      encouragementPrompt: '您的肌力維持得很穩定，規律練習就是在為日常活動保本，繼續加油！',
      caregiverWatchTip: '持續記錄數位重訓各動作的向心／離心負荷，並在滿週期時提醒安排追蹤前測。',
    };
  }
  return {
    headline: '尚缺握力或坐站量測，補齊前測即可追蹤肌力與生活自理變化',
    activities: [
      '建立握力與 30 秒坐站基準，可具體看見提物與起身能力的進步',
      '搭配重訓紀錄能協助團隊評估防跌與肌少症風險參考',
    ],
    encouragementPrompt: '下次回診或訪視做完簡單的握力與坐站小測驗，就能更清楚看見您每天運動累積的進步喔！',
    caregiverWatchTip: '建議於下次訪視或回診前協助安排握力與 30 秒坐站基礎量測（未實測前不補值）。',
  };
}

function metabolicLifeBenefit(status: IndicatorStatus): DailyLifeBenefit {
  if (status === 'improving') {
    return {
      headline: '心肺耐力與代謝動能提升，外出活動續航力更好',
      activities: [
        '公園散步或逛市場可走更長距離較不易喘',
        '日常基礎代謝與能量消耗提升，有助血壓／血糖長期穩定',
        '午後精神較佳、不易做一點家事就疲累',
      ],
      encouragementPrompt: '您的心肺耐力與體力明顯提升，出門散步或買菜會更有續航力，請繼續保持這個好節奏！',
      caregiverWatchTip: '留意近期單場高費力事件的原因（睡眠、進食或阻力設定），確保耐力進步時不過度勉強。',
    };
  }
  if (status === 'attention') {
    return {
      headline: '近期活動耐力出現費力或疲累訊號，先穩住節奏再逐步累積',
      activities: [
        '將運動拆成較輕鬆的分段節奏，有助維持外出散步體力而不過度喘累',
        '配合充足水分與進食安排，可讓日常家務與活動更穩定',
      ],
      encouragementPrompt: '覺得喘或累時先停下來休息是保護自己的好習慣，我們把步調放緩，一樣能慢慢累積好體力。',
      caregiverWatchTip: '下次運動前先詢問睡眠、進食與呼吸舒適度；若長輩自述疲累或 RPE ≥ 7，應即刻放慢或分段休息。',
    };
  }
  if (status === 'stable') {
    return {
      headline: '近期活動量與心肺負荷平穩，有助維持日常精神與代謝節奏',
      activities: [
        '規律完成居家有氧能維持日常步行與上下樓的體力',
        '穩定代謝活動量有助長期維持血壓、血糖與體重平衡',
      ],
      encouragementPrompt: '您這週的運動節奏非常穩健，持之以恆就是維持體力最好的方法！',
      caregiverWatchTip: '鼓勵維持既定每週頻率與時間；若有缺測分鐘請協助確認穿戴位置，不需額外加強度。',
    };
  }
  return {
    headline: '尚無近期有氧或心肺前測資料，開始規律記錄即可追蹤體能耐力',
    activities: [
      '記錄每場運動分鐘數與強度（METs）可追蹤外出散步與家務續航力',
      '搭配體組成或最大攝氧量評估有助醫師檢視長期代謝趨勢',
    ],
    encouragementPrompt: '從短時間、輕鬆的居家活動開始記錄，就能一步步看見自己的體力變化！',
    caregiverWatchTip: '協助長輩開始記錄居家有氧場次並確認器材資料正常回傳。',
  };
}

function cardiacLifeBenefit(status: IndicatorStatus, hasImprovingRestingHr: boolean): DailyLifeBenefit {
  if (status === 'improving') {
    return {
      headline: '休息時心跳更沉穩，代表心臟日常做功負擔減輕',
      activities: [
        '靜坐看電視或睡前較不易感到心悸與胸悶',
        '日常整理家務時心率波動較平穩、恢復較快',
      ],
      encouragementPrompt: '您的休息心跳越來越平穩，代表心臟日常工作更輕鬆，規律安全的運動很有幫助！',
      caregiverWatchTip: '持續於運動前確認靜息心跳與血壓，維持溫和暖身與緩和流程。',
    };
  }
  if (status === 'attention') {
    return {
      headline: hasImprovingRestingHr
        ? '長期靜息心跳趨勢正向，但近期有心率或負荷波動需先安全確認'
        : '近期出現心率上限、缺測或用藥交互訊號，回診確認後活動更安心',
      activities: [
        '依醫師確認的心率安全範圍活動，能安心散步與做家務並降低胸悶風險',
        '運動前後留出暖身與靜坐緩和時間，有助心跳與血壓平穩恢復',
      ],
      encouragementPrompt: '運動時覺得心跳太快、很喘或頭暈，立刻停下來休息就是最安全也最聰明的做法！',
      caregiverWatchTip: '運動前核對服藥與靜息心跳，確認心率感測器貼合不漏測；若 RPE ≥ 7 或出現喘悸立即停止並回報。',
    };
  }
  if (status === 'stable') {
    return {
      headline: '靜息與運動心率表現平穩，日常活動心臟負荷在安全範圍內',
      activities: [
        '日常居家走動、買菜與輕度家務較不易出現異常喘悸',
        '維持安全區間內的規律活動有助心臟維持穩定節律',
      ],
      encouragementPrompt: '您的心跳在運動前後都很平穩，照著現在舒服的步調持續活動就很棒！',
      caregiverWatchTip: '持續於運動前後量測血壓與心跳，確認長輩無頭暈、胸悶或異常疲累。',
    };
  }
  return {
    headline: '尚缺靜息心跳與有效心率紀錄，補齊量測可協助評估心臟活動負荷',
    activities: [
      '固定記錄運動前靜息心跳有助醫師觀察長期心臟負荷變化',
      '完整心率紀錄能讓居家運動安全上限提醒更準確',
    ],
    encouragementPrompt: '下次運動前記得配戴心率手環並量一下休息心跳，讓團隊更安心守護您！',
    caregiverWatchTip: '確認心率手環電量與配戴貼合度，並在運動前後補登基礎心跳與血氧。',
  };
}

function buildSarcopeniaCard(
  snapshot: AuthorizedSnapshot,
  medContext: MedicationContext | null,
): ClinicalIndicatorCard {
  const baselines = sortBaselinesAsc(snapshot.baselines);
  const firstB = baselines.length >= 2 ? baselines[0] : null;
  const lastB = baselines.length >= 1 ? baselines[baselines.length - 1] : null;
  const strengthSessionsAsc = sortSessionsAsc(
    snapshot.sessions.filter((session) => session.equipment === 'strength' && session.strength.length > 0),
  );
  const sex = snapshot.person.sex;
  const metrics: ClinicalMetricEvidence[] = [];
  const dataGaps: string[] = [];

  const gripCutoff = sex === 'female'
    ? 'AWGS 2019 女性篩檢參考 ≥ 18.0 kg（非診斷）'
    : sex === 'male'
      ? 'AWGS 2019 男性篩檢參考 ≥ 28.0 kg（非診斷）'
      : 'AWGS 2019 篩檢參考：女性 ≥ 18.0 kg／男性 ≥ 28.0 kg（未指定性別，僅供對照）';

  const gripBaseline = firstB ? firstB.gripKg : null;
  const gripCurrent = lastB ? lastB.gripKg : null;
  const gripDelta = deltaOf(gripBaseline, gripCurrent);
  metrics.push({
    id: 'gripKg',
    label: '握力',
    unit: 'kg',
    baselineValue: gripBaseline,
    currentValue: gripCurrent,
    ...gripDelta,
    referenceCutOff: gripCutoff,
    sourceDate: lastB ? lastB.date : null,
    sourceLabel: lastB ? `${lastB.label} (${lastB.date})` : '尚未量測（未補值）',
  });

  const sitBaseline = firstB ? firstB.sitToStand : null;
  const sitCurrent = lastB ? lastB.sitToStand : null;
  const sitDelta = deltaOf(sitBaseline, sitCurrent);
  metrics.push({
    id: 'sitToStand',
    label: '30 秒坐站',
    unit: '次/30秒',
    baselineValue: sitBaseline,
    currentValue: sitCurrent,
    ...sitDelta,
    referenceCutOff: '高齡下肢肌力參考 ≥ 12 次／30 秒（< 12 次屬弱肌力留意區間，非診斷）',
    sourceDate: lastB ? lastB.date : null,
    sourceLabel: lastB ? `${lastB.label} (${lastB.date})` : '尚未量測（未補值）',
  });

  const muscleBaseline = firstB ? firstB.muscleKg : null;
  const muscleCurrent = lastB ? lastB.muscleKg : null;
  const muscleDelta = deltaOf(muscleBaseline, muscleCurrent);
  metrics.push({
    id: 'muscleKg',
    label: '總肌肉量',
    unit: 'kg',
    baselineValue: muscleBaseline,
    currentValue: muscleCurrent,
    ...muscleDelta,
    referenceCutOff: '以個人前後測變化追蹤（未實測四肢骨骼肌指數 ASM，不推估）',
    sourceDate: lastB ? lastB.date : null,
    sourceLabel: lastB ? `${lastB.label} (${lastB.date})` : '尚未量測（未補值）',
  });

  // 同動作數位重訓重量進展（依 date + time 排序，嚴禁跨動作混算平均）
  type ExercisePoint = { date: string; sessionId: string; concentricKg: number; eccentricKg: number };
  const byExercise = new Map<string, ExercisePoint[]>();
  for (const session of strengthSessionsAsc) {
    for (const set of session.strength) {
      const list = byExercise.get(set.exercise) ?? [];
      list.push({
        date: session.date,
        sessionId: session.id,
        concentricKg: set.concentricKg,
        eccentricKg: set.eccentricKg,
      });
      byExercise.set(set.exercise, list);
    }
  }

  let selectedExercise: { name: string; points: ExercisePoint[] } | null = null;
  for (const [name, points] of byExercise.entries()) {
    if (!selectedExercise) {
      selectedExercise = { name, points };
    } else if (
      points.length > selectedExercise.points.length ||
      (points.length === selectedExercise.points.length && name === '腿部推蹬')
    ) {
      selectedExercise = { name, points };
    }
  }

  let sameExerciseImproved = false;
  const regressedExercises: string[] = [];
  for (const [name, points] of byExercise.entries()) {
    if (points.length < 2) continue;
    const earliest = points[0];
    const latest = points[points.length - 1];
    if (latest.concentricKg < earliest.concentricKg || latest.eccentricKg < earliest.eccentricKg) {
      regressedExercises.push(`${name}（向心 ${earliest.concentricKg}→${latest.concentricKg} kg、離心 ${earliest.eccentricKg}→${latest.eccentricKg} kg）`);
    }
  }
  if (selectedExercise) {
    const earliest = selectedExercise.points[0];
    const latest = selectedExercise.points[selectedExercise.points.length - 1];
    const hasPair = selectedExercise.points.length >= 2;
    const concBase = hasPair ? earliest.concentricKg : null;
    const concCurr = latest.concentricKg;
    const concDelta = deltaOf(concBase, concCurr);
    const eccDelta = hasPair ? round1(latest.eccentricKg - earliest.eccentricKg) : null;
    if ((concDelta.delta !== null && concDelta.delta > 0) || (eccDelta !== null && eccDelta > 0)) {
      sameExerciseImproved = true;
    }
    metrics.push({
      id: 'strengthSameExercise',
      label: `數位重訓同動作（${selectedExercise.name}・向心）`,
      unit: 'kg',
      baselineValue: concBase,
      currentValue: concCurr,
      ...concDelta,
      referenceCutOff: `同動作依日期比對（最新離心 ${latest.eccentricKg} kg，不跨動作混算平均）`,
      sourceDate: latest.date,
      sourceLabel: hasPair
        ? `${earliest.date} → ${latest.date}（共 ${selectedExercise.points.length} 場同動作）`
        : `單場實測 (${latest.date})`,
    });
  }

  if (!sex) {
    dataGaps.push('個案未登錄生理性別，無法套用 AWGS 性別握力切點（僅呈現實測數值）。');
  }
  if (baselines.length === 0) {
    dataGaps.push(
      snapshot.person.condition.includes('肌少')
        ? '病史關注肌少風險，但尚缺握力、30 秒坐站與體組成前後測（不補值），建議優先補測。'
        : '尚無握力、30 秒坐站與肌肉量前後測紀錄（不補值）。',
    );
  } else if (baselines.length === 1) {
    dataGaps.push('目前僅有 1 次基礎前測，待後續追蹤測驗即可計算前後測變化量。');
  }
  if (strengthSessionsAsc.length === 0) {
    dataGaps.push('近期尚無數位重訓場次紀錄。');
  }

  const gripBelowCutoff = gripCurrent !== null && (
    (sex === 'female' && gripCurrent < 18) ||
    (sex === 'male' && gripCurrent < 28)
  );
  const sitWeak = sitCurrent !== null && sitCurrent < 12;
  const hasBaselineImprovement =
    (gripDelta.delta !== null && gripDelta.delta > 0) ||
    (sitDelta.delta !== null && sitDelta.delta > 0);
  const hasBaselineRegression =
    (gripDelta.delta !== null && gripDelta.delta < 0) ||
    (sitDelta.delta !== null && sitDelta.delta < 0);
  const hasStrengthRegression = regressedExercises.length > 0;

  let status: IndicatorStatus;
  if (baselines.length === 0 && strengthSessionsAsc.length === 0) {
    status = 'insufficient_data';
  } else if (hasBaselineRegression || gripBelowCutoff || sitWeak || hasStrengthRegression) {
    status = 'attention';
  } else if ((baselines.length >= 2 && hasBaselineImprovement) || sameExerciseImproved) {
    status = 'improving';
  } else {
    status = 'stable';
  }

  let summary: string;
  if (status === 'insufficient_data') {
    summary = snapshot.person.condition.includes('肌少')
      ? '病史標註肌少關注，目前尚缺握力、坐站前測與重訓場次（不補值），建議安排基礎評估。'
      : '尚缺握力、30 秒坐站前後測與數位重訓場次，維持「資料不足（未補值）」。';
  } else if (status === 'improving' && firstB && lastB && hasBaselineImprovement) {
    const parts: string[] = [];
    if (gripDelta.delta !== null) {
      parts.push(`握力由 ${firstB.gripKg} ${gripDelta.delta > 0 ? '提升至' : '維持於'} ${lastB.gripKg} kg（${gripDelta.delta >= 0 ? '+' : ''}${gripDelta.delta} kg）`);
    }
    if (sitDelta.delta !== null) {
      parts.push(`30 秒坐站由 ${firstB.sitToStand} ${sitDelta.delta > 0 ? '增至' : '維持於'} ${lastB.sitToStand} 次`);
    }
    summary = `${parts.join('、')}，肌力指標呈正向改善。`;
  } else if (status === 'improving' && selectedExercise) {
    const earliest = selectedExercise.points[0];
    const latest = selectedExercise.points[selectedExercise.points.length - 1];
    summary = `數位重訓「${selectedExercise.name}」同動作向心重量由 ${earliest.concentricKg} 提升至 ${latest.concentricKg} kg，下肢／上肢肌力持續進步。`;
  } else if (status === 'attention') {
    const improvements: string[] = [];
    if (firstB && lastB && gripDelta.delta !== null && gripDelta.delta > 0) {
      improvements.push(`握力 ${firstB.gripKg}→${lastB.gripKg} kg（+${gripDelta.delta} kg）`);
    }
    if (firstB && lastB && sitDelta.delta !== null && sitDelta.delta > 0) {
      improvements.push(`30 秒坐站 ${firstB.sitToStand}→${lastB.sitToStand} 次（+${sitDelta.delta} 次）`);
    }
    if (sameExerciseImproved && selectedExercise) {
      const earliest = selectedExercise.points[0];
      const latest = selectedExercise.points[selectedExercise.points.length - 1];
      improvements.push(`重訓「${selectedExercise.name}」${earliest.concentricKg}→${latest.concentricKg} kg`);
    }

    const concerns: string[] = [];
    if (gripBelowCutoff && gripCurrent !== null) {
      const cutoff = sex === 'male' ? '28.0' : '18.0';
      concerns.push(`最新握力 ${gripCurrent} kg 仍低於 AWGS ${cutoff} kg 切點`);
    }
    if (sitWeak && sitCurrent !== null) {
      concerns.push(`最新 30 秒坐站 ${sitCurrent} 次低於 12 次參考切點`);
    }
    if (firstB && lastB && gripDelta.delta !== null && gripDelta.delta < 0) {
      concerns.push(`握力由 ${firstB.gripKg} 退步至 ${lastB.gripKg} kg（${gripDelta.delta} kg）`);
    }
    if (firstB && lastB && sitDelta.delta !== null && sitDelta.delta < 0) {
      concerns.push(`30 秒坐站由 ${firstB.sitToStand} 退步至 ${lastB.sitToStand} 次（${sitDelta.delta} 次）`);
    }
    if (hasStrengthRegression) {
      concerns.push(`數位重訓同動作負荷下降：${regressedExercises.join('、')}`);
    }

    summary = improvements.length > 0
      ? `雖見部分進步（${improvements.join('、')}），但目前${concerns.join('、')}，建議回診評估肌少風險。`
      : `${concerns.join('、')}，建議回診評估肌少風險。`;
  } else {
    summary = strengthSessionsAsc.length > 0
      ? `已有 ${strengthSessionsAsc.length} 場數位重訓紀錄，同動作重量維持穩定${baselines.length === 0 ? '；尚缺握力／坐站前後測對照' : ''}。`
      : '前後測肌力指標維持平穩，持續依計畫追蹤。';
  }

  const { linkedMedicationIds, medicationNote } = medicationLinkForIndicator('sarcopenia', medContext);

  return {
    key: 'sarcopenia',
    title: '肌肉力量與肌少症參考',
    clinicalDomain: '肌少症篩檢參考（非診斷）',
    windowLabel: '前後測＋數位重訓同動作紀錄',
    status,
    statusLabel: INDICATOR_STATUS_LABELS[status],
    summary,
    metrics,
    dataGaps,
    lifeBenefit: sarcopeniaLifeBenefit(status),
    linkedMedicationIds,
    medicationNote,
    relatedSessionIds: sortSessionsDesc(strengthSessionsAsc).slice(0, 4).map((session) => session.id),
  };
}

function buildMetabolicCard(
  snapshot: AuthorizedSnapshot,
  medContext: MedicationContext | null,
): ClinicalIndicatorCard {
  const baselines = sortBaselinesAsc(snapshot.baselines);
  const firstB = baselines.length >= 2 ? baselines[0] : null;
  const lastB = baselines.length >= 1 ? baselines[baselines.length - 1] : null;
  const latestSessionDate = maxDate(snapshot.sessions.map((session) => session.date));
  const recent7Start = latestSessionDate !== null ? shiftIsoDate(latestSessionDate, -6) : null;
  const recent7 = recent7Start !== null
    ? sortSessionsDesc(snapshot.sessions.filter((session) => session.date >= recent7Start))
    : [];
  const plan = snapshot.plan;

  const metrics: ClinicalMetricEvidence[] = [];
  const dataGaps: string[] = [];

  const vo2Base = firstB ? firstB.vo2max : null;
  const vo2Curr = lastB ? lastB.vo2max : null;
  const vo2Delta = deltaOf(vo2Base, vo2Curr);
  metrics.push({
    id: 'vo2max',
    label: '最大攝氧量 (VO2max)',
    unit: 'mL/kg/min',
    baselineValue: vo2Base,
    currentValue: vo2Curr,
    ...vo2Delta,
    referenceCutOff: '以個人前後測提升趨勢判讀（Δ ≥ +0.5 具正向意義，非診斷）',
    sourceDate: lastB ? lastB.date : null,
    sourceLabel: lastB ? `${lastB.label} (${lastB.date})` : '尚未量測（未補值）',
  });

  const avgMets = recent7.length > 0
    ? round1(recent7.reduce((sum, s) => sum + s.avgMets, 0) / recent7.length)
    : null;
  const totalMetMinutes = recent7.length > 0
    ? round1(recent7.reduce((sum, s) => sum + s.avgMets * s.durationMinutes, 0))
    : null;

  metrics.push({
    id: 'avgMets7d',
    label: '近 7 日每場平均 METs',
    unit: 'METs',
    baselineValue: null,
    currentValue: avgMets,
    delta: null,
    deltaDirection: 'unknown',
    referenceCutOff: plan
      ? `核定目標區間 ${plan.metsLow}–${plan.metsHigh} METs`
      : '高齡居家有氧一般參考 2.5–4.0 METs',
    sourceDate: latestSessionDate,
    sourceLabel: recent7.length > 0 ? `近 7 日 ${recent7.length} 場實測` : '近 7 日無場次',
  });

  const weeklyTargetMetMin = plan !== null
    ? round1(plan.weeklySessions * plan.minutesPerSession * plan.metsLow)
    : null;

  metrics.push({
    id: 'metMinutes7d',
    label: '近 7 日累計代謝活動量',
    unit: 'MET-min',
    baselineValue: weeklyTargetMetMin,
    currentValue: totalMetMinutes,
    ...deltaOf(weeklyTargetMetMin, totalMetMinutes),
    comparisonKind: 'target',
    referenceLabel: '週目標',
    referenceCutOff: weeklyTargetMetMin !== null
      ? `對照核定週目標下限 ${weeklyTargetMetMin} MET-min（開立滿 7 日才啟用達標判定）`
      : '以實際場次 METs × 分鐘累計',
    sourceDate: latestSessionDate,
    sourceLabel: recent7Start && latestSessionDate
      ? `${recent7Start} 至 ${latestSessionDate}（${recent7.length} 場）`
      : '近 7 日無場次',
  });

  const fatBase = firstB ? firstB.bodyFatPct : null;
  const fatCurr = lastB ? lastB.bodyFatPct : null;
  metrics.push({
    id: 'bodyFatPct',
    label: '體脂率',
    unit: '%',
    baselineValue: fatBase,
    currentValue: fatCurr,
    ...deltaOf(fatBase, fatCurr),
    referenceCutOff: '以個人前後測變化追蹤體組成趨勢',
    sourceDate: lastB ? lastB.date : null,
    sourceLabel: lastB ? `${lastB.label} (${lastB.date})` : '尚未量測（未補值）',
  });

  const fatigueSessions = recent7.filter((session) => session.stopReason === 'fatigue');
  const highRpeSessions = recent7.filter((session) => session.rpe >= 7);
  const gapSessions = recent7.filter((session) => session.missingMinutes > 0);
  const planElapsed7Days = plan !== null && latestSessionDate !== null && latestSessionDate >= shiftIsoDate(plan.startDate, 6);
  const lowVolume = planElapsed7Days && (
    recent7.length < 2 ||
    (weeklyTargetMetMin !== null && totalMetMinutes !== null && totalMetMinutes < weeklyTargetMetMin * 0.6)
  );
  const vo2Improved = vo2Delta.delta !== null && vo2Delta.delta >= 0.5;
  const avgMetsInRange = avgMets !== null && plan !== null && avgMets >= plan.metsLow && avgMets <= plan.metsHigh;

  if (baselines.length === 0) {
    dataGaps.push('尚缺最大攝氧量（VO2max）與體脂率前後測紀錄（不補值）。');
  }
  if (gapSessions.length > 0) {
    const mins = gapSessions.reduce((sum, s) => sum + s.missingMinutes, 0);
    dataGaps.push(`近 7 日共 ${gapSessions.length} 場含心率缺測（合計 ${mins} 分鐘，已明確標記不補值）。`);
  }
  if (plan !== null && !planElapsed7Days && recent7.length > 0) {
    dataGaps.push(`計畫自 ${plan.startDate} 開始尚未滿 7 日，暫不以完整週目標判定活動量不足。`);
  }

  let status: IndicatorStatus;
  if (recent7.length === 0 && baselines.length === 0) {
    status = 'insufficient_data';
  } else if (
    (vo2Delta.delta !== null && vo2Delta.delta < -0.5) ||
    fatigueSessions.length > 0 ||
    (!vo2Improved && highRpeSessions.length > 0) ||
    lowVolume
  ) {
    status = 'attention';
  } else if (
    vo2Improved ||
    (planElapsed7Days &&
      weeklyTargetMetMin !== null &&
      totalMetMinutes !== null &&
      totalMetMinutes >= weeklyTargetMetMin * 0.75 &&
      avgMetsInRange &&
      highRpeSessions.length === 0)
  ) {
    status = 'improving';
  } else {
    status = 'stable';
  }

  let summary: string;
  if (status === 'insufficient_data') {
    summary = '尚無近 7 日運動紀錄與心肺前後測，維持「資料不足（未補值）」。';
  } else if (status === 'improving' && vo2Improved && firstB && lastB) {
    const highRpeNote = highRpeSessions.length > 0
      ? `；另註記 ${highRpeSessions[0].date.slice(5).replace('-', '/')} ${highRpeSessions[0].id}（RPE ${highRpeSessions[0].rpe}）建議留意費力反應`
      : '';
    summary = `最大攝氧量由 ${firstB.vo2max} 升至 ${lastB.vo2max} mL/kg/min（+${vo2Delta.delta}），近 7 日完成 ${recent7.length} 場累計 ${totalMetMinutes} MET-min${highRpeNote}。`;
  } else if (status === 'improving') {
    summary = `近 7 日完成 ${recent7.length} 場，平均 ${avgMets} METs 落於核定區間，累計 ${totalMetMinutes} MET-min 達標率良好。`;
  } else if (status === 'attention') {
    if (fatigueSessions.length > 0) {
      const f = fatigueSessions[0];
      summary = `近 7 日場次 ${f.id}（${f.date}）因疲累提前中止${f.selfReport ? `（自述「${f.selfReport}」）` : ''}，建議回診檢視體能負荷與作息／進食安排。`;
    } else if (highRpeSessions.length > 0) {
      const h = highRpeSessions[0];
      summary = `近 7 日場次 ${h.id}（${h.date}）自覺費力達 RPE ${h.rpe} 分偏高，建議回診評估運動強度與耐力反應。`;
    } else if (vo2Delta.delta !== null && vo2Delta.delta < -0.5) {
      summary = `最大攝氧量較前測下降 ${Math.abs(vo2Delta.delta)} mL/kg/min，建議回診評估體能與活動安排。`;
    } else {
      summary = `計畫已滿 7 日但近 7 日僅完成 ${recent7.length} 場（${totalMetMinutes ?? 0} MET-min），低於核定週目標 60%，建議檢視執行阻礙。`;
    }
  } else {
    summary = `近 7 日完成 ${recent7.length} 場、平均 ${avgMets ?? '—'} METs（累計 ${totalMetMinutes ?? 0} MET-min），表現穩定${gapSessions.length > 0 ? '，另揭露心率缺測分鐘不補值' : ''}。`;
  }

  const { linkedMedicationIds, medicationNote } = medicationLinkForIndicator('metabolic', medContext);

  return {
    key: 'metabolic',
    title: '心肺耐力與代謝指標',
    clinicalDomain: '心肺耐力與代謝當量參考（非診斷）',
    windowLabel: '前後測＋近 7 日實測',
    status,
    statusLabel: INDICATOR_STATUS_LABELS[status],
    summary,
    metrics,
    dataGaps,
    lifeBenefit: metabolicLifeBenefit(status),
    linkedMedicationIds,
    medicationNote,
    relatedSessionIds: recent7.slice(0, 5).map((session) => session.id),
  };
}

function buildCardiacCard(
  snapshot: AuthorizedSnapshot,
  medContext: MedicationContext | null,
): ClinicalIndicatorCard {
  const baselines = sortBaselinesAsc(snapshot.baselines);
  const firstB = baselines.length >= 2 ? baselines[0] : null;
  const lastB = baselines.length >= 1 ? baselines[baselines.length - 1] : null;
  const latestSessionDate = maxDate(snapshot.sessions.map((session) => session.date));
  const recent14Start = latestSessionDate !== null ? shiftIsoDate(latestSessionDate, -13) : null;
  const recent14 = recent14Start !== null
    ? sortSessionsDesc(snapshot.sessions.filter((session) => session.date >= recent14Start))
    : [];
  const plan = snapshot.plan;

  const metrics: ClinicalMetricEvidence[] = [];
  const dataGaps: string[] = [];

  const restBase = firstB ? firstB.restingBpm : null;
  const restCurr = lastB ? lastB.restingBpm : null;
  const restDelta = deltaOf(restBase, restCurr);
  metrics.push({
    id: 'restingBpm',
    label: '前／後測安靜心率',
    unit: 'bpm',
    baselineValue: restBase,
    currentValue: restCurr,
    ...restDelta,
    referenceCutOff: '成人靜息心率一般參考 55–85 bpm（> 90 或上升 ≥ +6 bpm 建議留意，非診斷）',
    sourceDate: lastB ? lastB.date : null,
    sourceLabel: lastB ? `${lastB.label} (${lastB.date})` : '尚未量測（未補值）',
  });

  const beforeBpmSessions = recent14.filter((session) => session.before !== null);
  const avgBeforeBpm = beforeBpmSessions.length > 0
    ? round1(beforeBpmSessions.reduce((sum, s) => sum + s.before!.bpm, 0) / beforeBpmSessions.length)
    : null;
  metrics.push({
    id: 'preSessionBpm14d',
    label: '近 14 日運動前靜息心跳均值',
    unit: 'bpm',
    baselineValue: null,
    currentValue: avgBeforeBpm,
    delta: null,
    deltaDirection: 'unknown',
    referenceCutOff: '取已實測之運動前血壓計心跳（缺測不納入平均）',
    sourceDate: beforeBpmSessions[0]?.date ?? null,
    sourceLabel: beforeBpmSessions.length > 0 ? `近 14 日 ${beforeBpmSessions.length} 場量測` : '未授權或無運動前量測',
  });

  const peakSessions = recent14.filter((session) => session.peakBpm !== null);
  const maxPeakBpm = peakSessions.length > 0
    ? Math.max(...peakSessions.map((session) => session.peakBpm!))
    : null;
  metrics.push({
    id: 'peakBpm14d',
    label: '近 14 日最高運動心率',
    unit: 'bpm',
    baselineValue: plan ? plan.bpmCeiling : null,
    currentValue: maxPeakBpm,
    ...deltaOf(plan ? plan.bpmCeiling : null, maxPeakBpm),
    comparisonKind: 'ceiling',
    referenceLabel: '安全上限',
    referenceCutOff: plan ? `醫療核定運動心率上限 ${plan.bpmCeiling} bpm` : '尚未設定心率上限',
    sourceDate: peakSessions[0]?.date ?? null,
    sourceLabel: peakSessions.length > 0 ? `近 14 日 ${peakSessions.length} 場有效心率` : '未授權或無心率紀錄',
  });

  // 嚴格 null 防呆（杜絕 null < 92 或 peakBpm === null 誤判）
  const hrOverLimitSessions = recent14.filter(
    (session) =>
      session.stopReason === 'heart-rate' ||
      (session.peakBpm !== null && plan !== null && session.peakBpm > plan.bpmCeiling),
  );
  const lowSpo2Sessions = recent14.filter(
    (session) =>
      session.samples.some((sample) => sample.spo2 !== null && sample.spo2 < 92) ||
      (session.after !== null && session.after.spo2 < 92),
  );
  const gapSessions = recent14.filter((session) => session.missingMinutes > 0);
  const cardiacCrossChecks = (medContext?.crossChecks ?? []).filter(
    (check) =>
      check.ruleCode === 'BETA_BLOCKER_HR_RPE_MISMATCH' ||
      check.ruleCode === 'DIURETIC_HR_DRIFT_OR_STOP' ||
      check.ruleCode === 'MISSED_DOSE_NEAR_ABNORMAL_SESSION',
  );

  const hasAnyHrData =
    restCurr !== null ||
    beforeBpmSessions.length > 0 ||
    peakSessions.length > 0 ||
    hrOverLimitSessions.length > 0 ||
    lowSpo2Sessions.length > 0 ||
    gapSessions.length > 0 ||
    cardiacCrossChecks.length > 0;

  if (baselines.length === 0) {
    dataGaps.push('尚無前／後測靜息心率基線（不補值）。');
  }
  if (gapSessions.length > 0) {
    const totalMissing = gapSessions.reduce((sum, s) => sum + s.missingMinutes, 0);
    dataGaps.push(`近 14 日共 ${gapSessions.length} 場心率缺測（合計 ${totalMissing} 分鐘，保留空白不補值）。`);
  }
  if (peakSessions.length === 0 && recent14.length > 0) {
    dataGaps.push('近 14 日場次未含有效心率明細（可能受限於存取範圍或感測缺測）。');
  }

  const restingHrElevated =
    (restCurr !== null && restCurr > 90) ||
    (restDelta.delta !== null && restDelta.delta >= 6);
  const hasImprovingRestingHr =
    restCurr !== null &&
    restDelta.delta !== null &&
    restDelta.delta <= -2 &&
    restCurr >= 55 &&
    restCurr <= 85;

  let status: IndicatorStatus;
  if (!hasAnyHrData) {
    status = 'insufficient_data';
  } else if (
    hrOverLimitSessions.length > 0 ||
    lowSpo2Sessions.length > 0 ||
    restingHrElevated ||
    gapSessions.length > 0 ||
    cardiacCrossChecks.some(
      (check) =>
        check.ruleCode === 'BETA_BLOCKER_HR_RPE_MISMATCH' ||
        check.ruleCode === 'DIURETIC_HR_DRIFT_OR_STOP',
    )
  ) {
    status = 'attention';
  } else if (hasImprovingRestingHr) {
    status = 'improving';
  } else {
    status = 'stable';
  }

  let summary: string;
  if (status === 'insufficient_data') {
    summary = '尚無靜息心跳前測與有效心率資料，維持「資料不足（未補值）」。';
  } else if (status === 'attention') {
    const reasons: string[] = [];
    if (hasImprovingRestingHr && firstB && lastB) {
      reasons.push(`長期靜息心率由 ${firstB.restingBpm} 降至 ${lastB.restingBpm} bpm 呈正向趨勢`);
    }
    if (hrOverLimitSessions.length > 0) {
      const top = hrOverLimitSessions[0];
      reasons.push(`近 14 日出現心率超限中止（${top.id}，${top.date}）`);
    }
    if (lowSpo2Sessions.length > 0) {
      reasons.push(`出現血氧低於 92% 事件（${lowSpo2Sessions[0].id}）`);
    }
    if (gapSessions.length > 0) {
      const mins = gapSessions.reduce((sum, s) => sum + s.missingMinutes, 0);
      reasons.push(`存在 ${mins} 分鐘心率缺測（不補值）`);
    }
    if (cardiacCrossChecks.some((c) => c.ruleCode === 'BETA_BLOCKER_HR_RPE_MISMATCH')) {
      reasons.push('命中乙型阻斷劑心率鈍化 × 高 RPE 交叉提醒');
    }
    if (cardiacCrossChecks.some((c) => c.ruleCode === 'DIURETIC_HR_DRIFT_OR_STOP')) {
      reasons.push('命中利尿劑併見提前中止／心率偏高提醒');
    }
    if (restingHrElevated) {
      reasons.push('靜息心率偏高或較前測明顯上升');
    }
    summary = `${reasons.join('，')}，建議回診優先檢視該日負荷與服藥紀錄。`;
  } else if (status === 'improving' && firstB && lastB) {
    summary = `靜息心率由 ${firstB.restingBpm} 穩定降至 ${lastB.restingBpm} bpm（${restDelta.delta} bpm），近 14 日未見心率超限或低血氧事件。`;
  } else {
    summary = `近 14 日心率維持於安全上限內（最高 ${maxPeakBpm ?? '—'} bpm），未見超限、低血氧或缺測異常。`;
  }

  const { linkedMedicationIds, medicationNote } = medicationLinkForIndicator('cardiac_resting_hr', medContext);
  const relatedSessionIds = [...new Set([
    ...hrOverLimitSessions.map((s) => s.id),
    ...gapSessions.map((s) => s.id),
    ...recent14.slice(0, 3).map((s) => s.id),
  ])].slice(0, 5);

  return {
    key: 'cardiac_resting_hr',
    title: '休息時心跳與心臟負荷',
    clinicalDomain: '心衰／心臟負荷參考（非診斷）',
    windowLabel: '前後測＋近 14 日心率紀錄',
    status,
    statusLabel: INDICATOR_STATUS_LABELS[status],
    summary,
    metrics,
    dataGaps,
    lifeBenefit: cardiacLifeBenefit(status, hasImprovingRestingHr),
    linkedMedicationIds,
    medicationNote,
    relatedSessionIds,
  };
}

export function buildClinicalIndicatorReport(
  snapshot: AuthorizedSnapshot,
  options?: {
    focus?: ClinicalFocusKey[];
    medicationContext?: MedicationContext | null;
  },
): ClinicalIndicatorReport {
  const activeFocus = normalizeFocus(options?.focus);
  const medContext = options?.medicationContext !== undefined
    ? options.medicationContext
    : buildMedicationContext(snapshot);

  const hasExerciseDetail = snapshot.sessions.length === 0 || snapshot.sessions.some(
    (session) =>
      session.samples.length > 0 ||
      session.before !== null ||
      session.after !== null ||
      session.peakBpm !== null,
  );

  const overallRisk = assessRisk({
    sessions: snapshot.sessions,
    alerts: snapshot.alerts,
    plan: snapshot.plan,
    pendingHelp: Boolean(snapshot.help),
    exerciseDetail: hasExerciseDetail,
  });

  const evaluatedThrough = maxDate([
    ...snapshot.sessions.map((session) => session.date),
    ...snapshot.baselines.map((baseline) => baseline.date),
    ...(snapshot.medicationLogs ?? []).map((log) => log.date),
  ]);

  const builders: Record<ClinicalIndicatorKey, () => ClinicalIndicatorCard> = {
    sarcopenia: () => buildSarcopeniaCard(snapshot, medContext),
    metabolic: () => buildMetabolicCard(snapshot, medContext),
    cardiac_resting_hr: () => buildCardiacCard(snapshot, medContext),
  };

  const cards: ClinicalIndicatorCard[] = [];
  for (const key of activeFocus) {
    if (key !== 'medications') {
      cards.push(builders[key]());
    }
  }

  return {
    caseId: snapshot.person.id,
    generatedFor: snapshot.person.name,
    evaluatedThrough,
    activeFocus,
    overallRisk,
    overallRiskWindowLabel: '近 3 日即時安全評估',
    cards,
    disclaimer: CLINICAL_INDICATOR_DISCLAIMER,
  };
}
