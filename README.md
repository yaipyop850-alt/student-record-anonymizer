# 학생부 PDF 익명화

나이스에서 출력한 학생부 PDF에서 학생 개인정보·학교정보·사진을 **실제로 삭제**하고, 무작위 식별코드와 대응표를 만드는 단일 HTML 앱입니다.
모든 처리는 브라우저 안에서만 이뤄지며 외부로 전송되지 않습니다(CSP로 외부 접속 차단).

## 원칙
- **실제 학생 PDF는 이 저장소에도, AI에도 올리지 않습니다.** 시험은 가상 샘플로만 합니다.
- 결과 PDF는 덮어 가리기가 아니라 글자·이미지를 지운 뒤, 다시 읽어 남은 정보를 검사(재검사)합니다.

## 만들기
```bash
npm install
npm run build          # → dist/학생부_익명화.html (약 7MB, 오프라인 단일 파일)
```

## 시험
```bash
SAMPLE=가상샘플.pdf npm test   # 엔진 시험: 2·3줄 주소, 여러 학생 묶음 분리 등
node test/e2e.mjs              # 크롬으로 전체 흐름 시험 (npm test 다음에)
```
`test/fixtures.mjs`가 가상 샘플로 시험용 PDF를 만듭니다. PDF 파일은 `.gitignore`로 저장소에 올라가지 않습니다.

## 구조
| 파일 | 역할 |
|---|---|
| `src/engine.js` | 탐지·학생별 분리·삭제(redaction)·재검사·평균 등급 계산 |
| `src/app.js` | 화면(검토, 재검사 결과, 저장) |
| `src/xlsx.js` | 대응표·분석용 목록 엑셀 작성 |
| `src/template.html` | 화면 틀과 스타일 |
| `assets/Pretendard-*.woff2` | 화면 글꼴 Pretendard 공식 배포 판 (SIL OFL 1.1) |
| `assets/ko-subset.ttf` | 대체 글자(○○, 코드, 워터마크)용 Noto Sans CJK KR 일부 (SIL OFL) |

## 변경 이력
- **v3.1.0** (2026-12-22) 화면 개편: 준비, 검토, 재검사와 저장 3단계, 밝은/어두운 화면 전환, 큰 글씨와 선 아이콘, Pretendard 내장, 맨 앞 설정 블록. 개인정보를 찾는 규칙은 v3.0.1과 같음. 결함 수정: 글꼴 구성에 따라 결과 PDF의 글자가 깨지고, 그때 남은 정보를 못 찾고도 재검사를 통과하던 문제
- **v3.0.1** (2026-12-17) 화면에 버전 표기, 빌드 시 `index.html`·`version.json` 자동 생성
- **v3** (2026-12) 주소를 '값 칸' 단위로 지움(여러 줄 주소), 첫 화면 사용 순서·버튼 안내, 한 파일에 여러 학생이 있으면 학생별로 자동 분리
- **v2** (2026-11) 수상 수여기관 탐지, 재검사 결과 번호·쪽수 표시와 해당 위치로 이동
- **v1** (2026-11) 첫 버전

## 웹에서 쓰기 (GitHub Pages)
저장소 루트의 `index.html`이 빌드된 앱입니다. 주소: https://yaipyop850-alt.github.io/student-record-anonymizer/
소스를 고친 뒤 `package.json`의 `version`·`released`를 올리고 `npm run build`를 실행하면 `index.html`과 `version.json`이 함께 갱신됩니다. 화면 위쪽에 버전이 표시되고, 업무 허브는 `version.json`을 읽어 최신 버전을 보여 줍니다.
앱은 인터넷 연결 없이 브라우저 안에서만 동작하며, PDF 파일은 어디에도 전송되지 않습니다.

## 라이선스
PDF 엔진 MuPDF(AGPL-3.0, Artifex Software)를 포함하므로 AGPL-3.0-or-later를 따릅니다.
