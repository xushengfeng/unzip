import * as zip from "jsr:@zip-js/zip-js@^2.7.53";
import { resolve, isAbsolute, join } from "jsr:@std/path@^1.1.2";

interface ParsedArgs {
	zipPath: string;
	outDir: string;
	password?: string;
	rawPasswordHex?: string;
}

function usage() {
	console.log(
		"用法: deno run src/main.ts <zip文件> [输出目录] [-p 明文密码] [-pr 十六进制raw密码]",
	);
	console.log("示例: deno run src/main.ts a.zip dist -p 123456");
	console.log("示例: deno run src/main.ts a.zip -pr d0dcc3a8b3f6c0b4b0acb2dd");
}

function parseArgs(args: string[]): ParsedArgs | null {
	if (args.includes("-h") || args.includes("--help")) {
		usage();
		return null;
	}
	let zipPath = "";
	let outDir = ".";
	let password: string | undefined;
	let rawPasswordHex: string | undefined;
	const positional: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === "-p") {
			password = args[++i];
		} else if (a === "-pr") {
			rawPasswordHex = args[++i];
		} else if (a.startsWith("-")) {
			console.error("未知参数:", a);
			return null;
		} else {
			positional.push(a);
		}
	}
	if (positional.length < 1) {
		console.error("缺少zip文件参数");
		usage();
		return null;
	}
	zipPath = positional[0];
	if (positional.length >= 2) {
		outDir = positional[1];
	}
	if (!isAbsolute(zipPath)) zipPath = resolve(Deno.cwd(), zipPath);
	if (!isAbsolute(outDir)) outDir = resolve(Deno.cwd(), outDir);
	return { zipPath, outDir, password, rawPasswordHex };
}

function hexToBytes(hex: string): Uint8Array {
	const cleaned = hex.replace(/[^0-9a-fA-F]/g, "");
	if (cleaned.length % 2 !== 0) {
		throw new Error("十六进制raw密码长度必须为偶数");
	}
	const bytes = new Uint8Array(cleaned.length / 2);
	for (let i = 0; i < cleaned.length; i += 2) {
		bytes[i / 2] = parseInt(cleaned.slice(i, i + 2), 16);
	}
	return bytes;
}

function writeFile(
	outBase: string,
	relativePath: string,
	data: Blob,
): Promise<void> {
	return new Promise((resolvePromise) => {
		const fullPath = join(outBase, relativePath);
		const parts = fullPath.split("/");
		parts.pop(); // remove file name
		const dirPath = parts.join("/");
		try {
			Deno.mkdirSync(dirPath, { recursive: true });
		} catch (_) {
			// 目录可能已存在，忽略
		}
		const fileReader = new FileReader();
		fileReader.onload = () => {
			const arrayBuffer = fileReader.result as ArrayBuffer;
			Deno.writeFileSync(fullPath, new Uint8Array(arrayBuffer));
			resolvePromise();
		};
		fileReader.readAsArrayBuffer(data);
	});
}

const parsed = parseArgs(Deno.args);
if (!parsed) {
	Deno.exit(1);
}

const { zipPath, outDir, password, rawPasswordHex } = parsed;
console.log(parsed);

try {
	Deno.statSync(zipPath);
} catch (_) {
	console.error("zip文件不存在:", zipPath);
	Deno.exit(1);
}

const blob = new Blob([Deno.readFileSync(zipPath)]);
const reader = new zip.BlobReader(blob);
const zipReader = new zip.ZipReader(reader);
const entries = await zipReader.getEntries();
for (const entry of entries) {
	console.log(entry.filename);
	const getter = entry.getData;
	if (!getter) {
		continue; // 可能是目录
	}
	if (entry.directory) continue;
	const dataBlobWriter = new zip.BlobWriter(zip.getMimeType(entry.filename));
	if (entry.encrypted) {
		if (!password && !rawPasswordHex) {
			console.error(
				"发现加密条目但未提供密码 (-p 或 -pr)。文件:",
				entry.filename,
			);
			continue;
		}
		try {
			const options: Record<string, unknown> = {};
			if (rawPasswordHex) {
				options.rawPassword = hexToBytes(rawPasswordHex);
			} else if (password) {
				options.password = password;
			}
			const data = await getter(dataBlobWriter, options);
			await writeFile(outDir, entry.filename, data);
		} catch (e2) {
			console.error("密码解密失败:", entry.filename, e2);
		}
	} else {
		const data = await getter(dataBlobWriter);
		await writeFile(outDir, entry.filename, data);
	}
}
