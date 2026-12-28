/**
 * 导入账本持久化：`<插件配置目录>/import-state.json`
 * - 绝不写入 KnowledgeOS 笔记 / Vault 摘抄目录，也不塞进 data.json 设置
 * - 读取严格校验；写入先完整序列化校验再落临时文件并原子替换
 * - 失败抛出带路径与原因的可读错误，调用方不提交半套内存状态
 */
import {
  IMPORT_STATE_FILE_NAME,
  emptyImportState,
  normalizeImportState,
  serializeImportState
} from "../utils/import-ledger";
import type { ImportState } from "../utils/import-types";
import { t } from "../i18n";

export interface ImportStateStorageAdapter {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
  mkdir?(path: string): Promise<void>;
  rename?(oldPath: string, newPath: string): Promise<void>;
  remove?(path: string): Promise<void>;
}

export class ImportStateStore {
  readonly folderPath: string;
  readonly filePath: string;

  constructor(
    private adapter: ImportStateStorageAdapter,
    pluginDir: string
  ) {
    this.folderPath = pluginDir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    this.filePath = this.folderPath ? `${this.folderPath}/${IMPORT_STATE_FILE_NAME}` : IMPORT_STATE_FILE_NAME;
  }

  async load(): Promise<ImportState> {
    let exists = false;
    try {
      exists = await this.adapter.exists(this.filePath);
    } catch (error) {
      throw new Error(t("import.store.loadCheckExists", { path: this.filePath, error: errorMessage(error) }));
    }
    if (!exists) return emptyImportState();

    let raw: string;
    try {
      raw = await this.adapter.read(this.filePath);
    } catch (error) {
      throw new Error(t("import.store.load", { path: this.filePath, error: errorMessage(error) }));
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(t("import.store.loadJson", { path: this.filePath, error: errorMessage(error) }));
    }
    try {
      return normalizeImportState(parsed);
    } catch (error) {
      throw new Error(t("import.store.load", { path: this.filePath, error: errorMessage(error) }));
    }
  }

  async save(state: ImportState): Promise<void> {
    // 先完整校验/序列化：格式非法时不触碰磁盘
    let json: string;
    try {
      json = serializeImportState(state);
    } catch (error) {
      throw new Error(t("import.store.save", { path: this.filePath, error: errorMessage(error) }));
    }

    try {
      if (this.folderPath && this.adapter.mkdir) {
        const exists = await this.adapter.exists(this.folderPath);
        if (!exists) await this.adapter.mkdir(this.folderPath);
      }
    } catch (error) {
      throw new Error(t("import.store.saveMkdir", { path: this.filePath, error: errorMessage(error) }));
    }

    const tmpPath = `${this.filePath}.tmp`;
    try {
      await this.adapter.write(tmpPath, json);
      if (this.adapter.rename) {
        try {
          await this.adapter.rename(tmpPath, this.filePath);
        } catch {
          // 某些平台/适配器不支持覆盖式 rename：回退为直接写入完整内容并清理临时文件
          await this.adapter.write(this.filePath, json);
          if (this.adapter.remove) await this.adapter.remove(tmpPath);
        }
      } else {
        await this.adapter.write(this.filePath, json);
        if (this.adapter.remove) await this.adapter.remove(tmpPath);
      }
    } catch (error) {
      // 清理临时文件，避免留下半套状态；清理失败不掩盖原始错误
      try {
        if (this.adapter.remove && (await this.adapter.exists(tmpPath))) await this.adapter.remove(tmpPath);
      } catch {
        // ignore cleanup failure
      }
      throw new Error(t("import.store.save", { path: this.filePath, error: errorMessage(error) }));
    }
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
