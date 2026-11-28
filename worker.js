importScripts('https://cdn.jsdelivr.net/pyodide/v0.26.2/full/pyodide.js');

let pyodide = null;

async function initPyodide() {
  try {
    pyodide = await loadPyodide();
    // Pyodide 기본 패키지 및 micropip을 통한 openpyxl 설치
    await pyodide.loadPackage(['numpy', 'pandas', 'micropip']);
    const micropip = pyodide.pyimport('micropip');
    await micropip.install('openpyxl');

    const response = await fetch('./model.py?v=' + Date.now());
    if (!response.ok) {
      throw new Error('model.py 파일을 불러올 수 없습니다 (HTTP ' + response.status + ')');
    }
    const pythonCode = await response.text();
    await pyodide.runPythonAsync(pythonCode);

    postMessage({ type: 'READY' });
  } catch (err) {
    postMessage({ error: `Pyodide 초기화 실패: ${err.message}` });
  }
}

initPyodide();

onmessage = async (event) => {
  const { type, payload } = event.data;
  if (!pyodide) {
    postMessage({ error: 'Python 환경이 아직 준비되지 않았습니다.' });
    return;
  }

  try {
    if (type === 'LOAD_EXCEL') {
      const uint8Array = new Uint8Array(payload.buffer);
      pyodide.FS.writeFile('/tmp/io_data.xlsx', uint8Array);
      const sheetsJson = pyodide.runPython(`get_excel_sheets('/tmp/io_data.xlsx')`);
      postMessage({ type: 'SHEETS_LOADED', payload: JSON.parse(sheetsJson) });
    }

    if (type === 'PARSE_SHEET') {
      const sheetName = JSON.stringify(payload.sheetName);
      const parsedJson = pyodide.runPython(`parse_io_sheet('/tmp/io_data.xlsx', ${sheetName})`);
      postMessage({ type: 'SHEET_PARSED', payload: JSON.parse(parsedJson) });
    }

    if (type === 'RUN_ANALYSIS') {
      const sheetName = JSON.stringify(payload.sheetName);
      const shockJson = JSON.stringify(payload.shockVector);
      const resultJson = pyodide.runPython(
        `run_io_analysis('/tmp/io_data.xlsx', ${sheetName}, '${shockJson}')`
      );
      postMessage({ type: 'ANALYSIS_DONE', payload: JSON.parse(resultJson) });
    }
  } catch (err) {
    postMessage({ error: err.message });
  }
};
