import json
import numpy as np
import pandas as pd

def get_excel_sheets(filepath):
    xl = pd.ExcelFile(filepath)
    return json.dumps({"sheets": xl.sheet_names})

def _extract_io_matrices(filepath, sheet_name):
    """
    엑셀 시트에서 산업 코드, 산업명, 중간투입행렬(Z), 부가가치벡터(V), 총투입벡터(X)를 추출합니다.
    한국은행 산업연관표 및 표준 정방형 투입산출표 구조를 자동 탐색합니다.
    """
    raw = pd.read_excel(filepath, sheet_name=sheet_name, header=None)
    raw = raw.dropna(how="all").dropna(axis=1, how="all").reset_index(drop=True)

    # 산업 코드와 이름이 시작되는 행/열 탐색 (숫자 블록이 시작되는 지점 찾기)
    num_df = raw.apply(pd.to_numeric, errors="coerce")

    start_row, start_col = None, None
    for r in range(len(raw)):
        for c in range(2, len(raw.columns)):
            # 3x3 이상 연속된 숫자 블록의 좌상단을 중간투입행렬(Z)의 시작으로 간주
            if r + 2 < len(raw) and c + 2 < len(raw.columns):
                block = num_df.iloc[r:r+3, c:c+3]
                if block.notna().all().all():
                    start_row, start_col = r, c
                    break
        if start_row is not None:
            break

    if start_row is None:
        raise ValueError(f"'{sheet_name}' 시트에서 유효한 산업연관표 숫자 행렬을 찾을 수 없습니다.")

    # 산업 부문 수(N) 산출: 대각 방향 및 하단 라벨 검사
    codes = []
    names = []
    for r in range(start_row, len(raw)):
        val_c0 = str(raw.iloc[r, start_col - 2]).strip() if start_col >= 2 else ""
        val_c1 = str(raw.iloc[r, start_col - 1]).strip() if start_col >= 1 else ""
        label = val_c1 if val_c1 and val_c1 != "nan" else val_c0

        # 중간투입계 / 부가가치계 / 총투입계 행에 도달하면 산업 부문 종료
        if any(k in label for k in ["중간투입", "부가가치", "총투입", "피용자", "합계"]):
            break
        if pd.isna(num_df.iloc[r, start_col]):
            break

        code_str = val_c0 if (val_c0 and val_c0 != "nan" and val_c0 != label) else f"S{len(names)+1:03d}"
        codes.append(code_str)
        names.append(label)

    n = len(names)
    if n < 2:
        raise ValueError("인식된 산업 부문이 2개 미만입니다. 엑셀 양식을 확인하세요.")

    Z = num_df.iloc[start_row:start_row+n, start_col:start_col+n].fillna(0.0).to_numpy(dtype=float)

    # 하단 행에서 '총투입' 및 '부가가치계' 행 탐색
    X = None
    V = None
    for r in range(start_row + n, len(raw)):
        row_text = " ".join([str(x) for x in raw.iloc[r, :start_col].tolist()])
        row_vals = num_df.iloc[r, start_col:start_col+n].fillna(0.0).to_numpy(dtype=float)
        if "총투입" in row_text or "총산출" in row_text:
            X = row_vals
        elif "부가가치계" in row_text or ("부가가치" in row_text and "합계" in row_text):
            V = row_vals

    # 명시적 총투입 행이 없으면 우측 끝 총산출 열 또는 열 합계로 대체
    if X is None or np.all(X == 0):
        # 우측 열 중 합계/총산출 열 탐색
        for c in range(start_col + n, len(raw.columns)):
            col_header = " ".join([str(x) for x in raw.iloc[:start_row, c].tolist()])
            if "총산출" in col_header or "총수요" in col_header or "합계" in col_header:
                candidate_x = num_df.iloc[start_row:start_row+n, c].fillna(0.0).to_numpy(dtype=float)
                if np.all(candidate_x > 0):
                    X = candidate_x
                    break
        if X is None or np.all(X == 0):
            X = Z.sum(axis=0) * 1.5  # 최소 폴백

    # 명시적 부가가치 행이 없으면 (총투입 - 중간투입계)로 산출
    if V is None or np.all(V == 0):
        V = np.maximum(X - Z.sum(axis=0), 0.0)

    return codes, names, Z, V, X

def parse_io_sheet(filepath, sheet_name):
    codes, names, Z, V, X = _extract_io_matrices(filepath, sheet_name)
    sectors = []
    for i in range(len(names)):
        sectors.append({
            "code": codes[i],
            "name": names[i],
            "total_output": float(X[i])
        })
    return json.dumps({
        "sheetName": sheet_name,
        "sectors": sectors
    })

def run_io_analysis(filepath, sheet_name, shock_json):
    codes, names, Z, V, X = _extract_io_matrices(filepath, sheet_name)
    shock = np.array(json.loads(shock_json), dtype=float)
    n = len(names)

    # 1. 투입계수행렬 A (A_ij = Z_ij / X_j)
    X_safe = np.where(X == 0, 1.0, X)
    A = Z / X_safe[np.newaxis, :]

    # 2. 레온티에프 역행렬 L = (I - A)^(-1)
    I = np.eye(n)
    try:
        L = np.linalg.inv(I - A)
    except np.linalg.LinAlgError:
        L = np.linalg.pinv(I - A)

    # 3. 부가가치율 벡터 v = V / X
    v_ratio = V / X_safe

    # 4. 생산유발액 ΔX = L * ΔY
    output_effect = L @ shock

    # 5. 부가가치유발액 ΔV = v_hat * L * ΔY
    va_effect = v_ratio * output_effect

    # 6. 전방연쇄효과(감응도계수) & 후방연쇄효과(영향력계수)
    # 감응도계수(FL_i) = (행 합계) / (전체 평균 행 합계)
    # 영향력계수(BL_j) = (열 합계) / (전체 평균 열 합계)
    row_sums = L.sum(axis=1)
    col_sums = L.sum(axis=0)
    mean_L_sum = L.sum() / n if n > 0 else 1.0

    forward_linkage = row_sums / mean_L_sum
    backward_linkage = col_sums / mean_L_sum

    total_shock = float(shock.sum())
    total_output_effect = float(output_effect.sum())
    total_va_effect = float(va_effect.sum())
    multiplier = (total_output_effect / total_shock) if total_shock != 0 else 0.0

    details = []
    for i in range(n):
        details.append({
            "code": codes[i],
            "name": names[i],
            "shock": float(shock[i]),
            "output_effect": float(output_effect[i]),
            "va_effect": float(va_effect[i]),
            "forward_linkage": float(forward_linkage[i]),
            "backward_linkage": float(backward_linkage[i]),
        })

    return json.dumps({
        "total_shock": total_shock,
        "total_output_effect": total_output_effect,
        "total_va_effect": total_va_effect,
        "multiplier": multiplier,
        "details": details
    })
