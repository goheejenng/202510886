const worker = new Worker('worker.js?v=' + Date.now());

let currentSectors = [];
let shockValues = {}; // { index: number }

const statusBar = document.getElementById('status-bar');
const sheetSelect = document.getElementById('sheet-select');
const sectorSearch = document.getElementById('sector-search');
const sectorTbody = document.getElementById('sector-tbody');
const btnLoadDefault = document.getElementById('btn-load-default');
const fileUpload = document.getElementById('file-upload');

// 파이썬 준비 전까지 버튼 비활성화
btnLoadDefault.disabled = true;
fileUpload.disabled = true;
btnLoadDefault.style.opacity = '0.5';

// Worker 메시지 수신 처리
worker.onmessage = (event) => {
  const { type, payload, error } = event.data;

  if (error) {
    statusBar.textContent = `오류 발생: ${error}`;
    statusBar.style.color = '#dc2626';
    return;
  }

  if (type === 'READY') {
    statusBar.textContent = '상태: Python(Pyodide) 및 NumPy/Pandas 준비 완료. 엑셀 자료를 불러오세요.';
    statusBar.style.color = '#047857';
    btnLoadDefault.disabled = false;
    fileUpload.disabled = false;
    btnLoadDefault.style.opacity = '1';
  }

  if (type === 'SHEETS_LOADED') {
    sheetSelect.innerHTML = '';
    payload.sheets.forEach((name) => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      sheetSelect.appendChild(opt);
    });
    statusBar.textContent = `상태: 엑셀 파일 로드 완료 (총 ${payload.sheets.length}개 시트 감지)`;
    if (payload.sheets.length > 0) {
      worker.postMessage({ type: 'PARSE_SHEET', payload: { sheetName: payload.sheets[0] } });
    }
  }

  if (type === 'SHEET_PARSED') {
    currentSectors = payload.sectors;
    shockValues = {};
    document.getElementById('section-select').style.display = 'block';
    document.getElementById('section-result').style.display = 'block';
    renderSectorTable();
    statusBar.textContent = `상태: [${payload.sheetName}] 시트 분석 준비 완료 (${currentSectors.length}개 산업 부문)`;
  }

  if (type === 'ANALYSIS_DONE') {
    renderAnalysisResult(payload);
    statusBar.textContent = '상태: 산업연관분석(레온티에프 역행렬 및 파급효과) 계산 완료';
  }
};

// 기본 내장 엑셀 로드 버튼
btnLoadDefault.addEventListener('click', async () => {
  statusBar.textContent = '상태: data/io-2023.xlsx 파일을 불러오는 중...';
  try {
    const res = await fetch('data/io-2023.xlsx');
    if (!res.ok) throw new Error('data/io-2023.xlsx 파일을 찾을 수 없습니다.');
    const buffer = await res.arrayBuffer();
    worker.postMessage({ type: 'LOAD_EXCEL', payload: { buffer } }, [buffer]);
  } catch (err) {
    statusBar.textContent = `파일 로드 실패: ${err.message}`;
  }
});

// 사용자 직접 엑셀 업로드
fileUpload.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  statusBar.textContent = `상태: [${file.name}] 읽는 중...`;
  const buffer = await file.arrayBuffer();
  worker.postMessage({ type: 'LOAD_EXCEL', payload: { buffer } }, [buffer]);
});

// 시트 변경 시 재파싱
sheetSelect.addEventListener('change', (e) => {
  worker.postMessage({ type: 'PARSE_SHEET', payload: { sheetName: e.target.value } });
});

// 산업 검색 필터링
sectorSearch.addEventListener('input', () => {
  renderSectorTable();
});

// 산업 테이블 렌더링
function renderSectorTable() {
  const keyword = sectorSearch.value.trim().toLowerCase();
  sectorTbody.innerHTML = '';

  currentSectors.forEach((sec, idx) => {
    if (
      keyword &&
      !sec.name.toLowerCase().includes(keyword) &&
      !String(sec.code).toLowerCase().includes(keyword)
    ) {
      return;
    }

    const tr = document.createElement('tr');
    const savedShock = shockValues[idx] || '';

    tr.innerHTML = `
      <td>${sec.code}</td>
      <td>${sec.name}</td>
      <td>${Number(sec.total_output).toLocaleString()}</td>
      <td>
        <input type="number" class="shock-input" data-idx="${idx}" value="${savedShock}" placeholder="0" step="100" />
      </td>
    `;
    sectorTbody.appendChild(tr);
  });

  document.querySelectorAll('.shock-input').forEach((input) => {
    input.addEventListener('input', (e) => {
      const idx = Number(e.target.dataset.idx);
      const val = parseFloat(e.target.value);
      if (!isNaN(val) && val !== 0) {
        shockValues[idx] = val;
      } else {
        delete shockValues[idx];
      }
    });
  });
}

// 파급효과 분석 실행 버튼
document.getElementById('btn-analyze').addEventListener('click', () => {
  const shockVector = new Array(currentSectors.length).fill(0);
  Object.entries(shockValues).forEach(([idx, val]) => {
    shockVector[Number(idx)] = val;
  });

  statusBar.textContent = '상태: Python에서 레온티에프 역행렬 및 파급효과 계산 중...';
  worker.postMessage({
    type: 'RUN_ANALYSIS',
    payload: {
      sheetName: sheetSelect.value,
      shockVector,
    },
  });
});

// 충격 입력 초기화
document.getElementById('btn-reset-shock').addEventListener('click', () => {
  shockValues = {};
  renderSectorTable();
});

// 분석 결과 렌더링
function renderAnalysisResult(data) {
  const summaryDiv = document.getElementById('summary-cards');
  summaryDiv.innerHTML = `
    <div class="summary-item">
      <div class="label">총 최종수요 충격액</div>
      <div class="value">${Number(data.total_shock).toLocaleString(undefined, { maximumFractionDigits: 1 })} 백만 원</div>
    </div>
    <div class="summary-item">
      <div class="label">총 생산유발액</div>
      <div class="value">${Number(data.total_output_effect).toLocaleString(undefined, { maximumFractionDigits: 1 })} 백만 원</div>
    </div>
    <div class="summary-item">
      <div class="label">총 부가가치유발액</div>
      <div class="value">${Number(data.total_va_effect).toLocaleString(undefined, { maximumFractionDigits: 1 })} 백만 원</div>
    </div>
    <div class="summary-item">
      <div class="label">평균 생산유발승수</div>
      <div class="value">${Number(data.multiplier).toFixed(3)}</div>
    </div>
  `;

  const resultTbody = document.getElementById('result-tbody');
  resultTbody.innerHTML = '';

  data.details.forEach((row) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${row.code}</td>
      <td>${row.name}</td>
      <td>${Number(row.shock).toLocaleString(undefined, { maximumFractionDigits: 1 })}</td>
      <td>${Number(row.output_effect).toLocaleString(undefined, { maximumFractionDigits: 1 })}</td>
      <td>${Number(row.va_effect).toLocaleString(undefined, { maximumFractionDigits: 1 })}</td>
      <td>${Number(row.forward_linkage).toFixed(3)}</td>
      <td>${Number(row.backward_linkage).toFixed(3)}</td>
    `;
    resultTbody.appendChild(tr);
  });
}
