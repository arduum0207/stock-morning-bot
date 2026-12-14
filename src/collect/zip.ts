/**
 * 최소 ZIP 해제 — 런타임 의존성을 dotenv 하나로 유지하려고 직접 구현했다.
 * DART 가 주는 "deflate · zip64 아님" 형태만 다루고, 벗어나면 throw 한다.
 * (corpCode.xml 전체 매핑, document.xml 공시 원문 둘 다 이 형태)
 */
import { inflateRawSync } from 'node:zlib';

const SIG_EOCD = 0x06054b50; // End of Central Directory
const SIG_CEN = 0x02014b50; // 중앙 디렉터리 엔트리
const SIG_LOC = 0x04034b50; // 로컬 파일 헤더

/**
 * ZIP 에서 첫 번째 .xml 엔트리를 꺼낸다.
 * 런타임 의존성을 dotenv 하나로 유지하려고 최소 구현했다 — DART 가 주는
 * "단일 파일 · deflate · zip64 아님" 형태만 다루고, 벗어나면 throw 한다.
 */
export function unzipFirstXml(buf: Buffer): Buffer {
  // EOCD 는 파일 끝에 있다. 주석이 붙어도 최대 64KB 안이라 뒤에서부터 훑는다.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP 형식이 아님 (EOCD 없음)');

  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16); // 중앙 디렉터리 시작 오프셋

  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== SIG_CEN) throw new Error('ZIP 중앙 디렉터리 손상');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const cmtLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);

    if (name.toLowerCase().endsWith('.xml')) {
      if (compSize === 0xffffffff || localOff === 0xffffffff) {
        throw new Error('zip64 는 지원하지 않음');
      }
      if (method !== 0 && method !== 8) throw new Error(`지원하지 않는 압축 방식(${method})`);
      if (buf.readUInt32LE(localOff) !== SIG_LOC) throw new Error('ZIP 로컬 헤더 손상');
      // 로컬 헤더의 이름·extra 길이는 중앙 디렉터리와 다를 수 있다 → 로컬에서 다시 읽는다.
      const start = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
      const data = buf.subarray(start, start + compSize);
      return method === 0 ? Buffer.from(data) : inflateRawSync(data);
    }
    p += 46 + nameLen + extraLen + cmtLen;
  }
  throw new Error('ZIP 안에 .xml 이 없음');
}

