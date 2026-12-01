import { notifyToast } from './toast-context';
import { userFacingError } from '../utils/userFacingError';
import { useT } from '../i18n';
﻿import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import styles from './ReviewManuscriptUpdateModal.module.css';
import { exportProjectAsAxureZip } from '../runtime/axure-export';
import { exportProjectAsHtmlReviewZip } from '../runtime/uedro-html-review-export';
import { getProject } from '../state/projects';
import { useProjectCollabContext } from '../collab/collab-context';
import { HTML_REVIEW_TYPE } from './reviewMeta';
import { DEFAULT_HTML_REVIEW_H5_SIZE, HTML_REVIEW_H5_SIZES, appendHtmlReviewUploadFields, type HtmlReviewCarrierType } from './uedroHtmlUpload';

/**
 * 更新评审稿 Modal：重新上传当前评审的评审稿。
 *
 * 对齐羽点原站"更新评审稿"小弹窗，表单仅两项，从上到下排列：
 *   - 评审稿（来源切换：上传 / 来自当前项目，默认"上传"）
 *   - 备注（textarea，可空）
 *
 * 两步流程：
 *   1. 上传阶段：两种来源都走 `POST /api/hik/uedro/reUploadManuscript`
 *      （multipart：file + manuscriptId + excelJson），拿回
 *      { manuscriptId, middleManuscriptId, reviewType, ... }。
 *   2. 确认阶段：点确定调 `POST /api/hik/uedro/reUploadConfirm`
 *      （JSON：manuscriptId + middleManuscriptId + description）。
 *
 * 样式与交互参考 ReviewAddModal：同样的画框结构、token、表单 item 布局、
 * 评审稿来源切换、上传区拖拽 / 点击选文件、字段级错误、底栏确定 / 取消。
 * 这是一个叠加在 ReviewListModal 之上的小 modal（z-index 更高）。
 */
const SUBTYPE_UPLOAD_HINT: Record<string, string> = {
  '1': '请上传交互评审文件的 zip、rar 包，小于 100MB',
  '2': '请上传视觉评审文件的 zip、rar 包，小于 100MB',
  '3': '请上传 pdf、word 格式的评审文件，小于 100MB',
  '4': '请上传 .xlsx 格式文件（目前不支持对象、窗格嵌入），小于 10MB',
  '11': '请上传 Pixso 平台导出 Handoff 评审文件，小于 100MB',
  [HTML_REVIEW_TYPE]: '请上传 html 评审文件 zip 包，小于 500MB',
};
const DEFAULT_HINT = '请上传评审稿';

/** reUpload 响应 data：{manuscriptId, middleManuscriptId, url, reviewType, ...}。 */
interface ReUploadInfo {
  manuscriptId: string;
  middleManuscriptId: string;
  reviewType?: string;
  fileName?: string;
  [k: string]: any;
}

export function ReviewManuscriptUpdateModal({
  open,
  onClose,
  reviewId,
  category,
  reviewName,
  projectId,
  manuscriptId,
  initialCarrierType,
  initialH5Size,
}: {
  open: boolean;
  onClose: () => void;
  /** 当前评审 ID（来自卡片 r.reviewId / r.id）。 */
  reviewId: string;
  /** 稿件分类 = 评审 reviewType（1/2/3/4/11…），仅用于上传提示。 */
  category: string;
  /** 评审名称，仅用于标题展示。 */
  reviewName?: string;
  /** 当前任务 ID（"来自当前项目"时用于导出评审包）。 */
  projectId?: string;
  /** 当前评审稿的已有稿件 ID（reUpload 必填字段）。 */
  manuscriptId: string;
  initialCarrierType?: string;
  initialH5Size?: string;
}) {
  const t = useT();
  const { workspaceContext } = useProjectCollabContext();
  const [reUploadInfo, setReUploadInfo] = useState<ReUploadInfo | null>(null);
  const [carrierType, setCarrierType] = useState<HtmlReviewCarrierType>('web');
  const [h5Size, setH5Size] = useState(DEFAULT_HTML_REVIEW_H5_SIZE);
  const [uploading, setUploading] = useState(false);
  const [description, setDescription] = useState('');
  // 评审稿来源：'upload' 手动上传 / 'project' 来自当前项目
  const [manuscriptSource, setManuscriptSource] = useState<'upload' | 'project'>('upload');
  // 当前 open-design 项目名称（用于"来自当前项目"时显示 zip 文件名）
  const [odProjectName, setOdProjectName] = useState('');
  // 从当前任务生成评审包并上传中
  const [exporting, setExporting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const aliveRef = useRef(true);

  const hint = SUBTYPE_UPLOAD_HINT[String(category)] ?? DEFAULT_HINT;
  const fileAccept = String(category) === HTML_REVIEW_TYPE ? '.zip' : undefined;

  function clearFieldError(key: string) {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  /** 当前项目评审稿 ZIP 文件名（HTML 资源包或 Axure 交互稿）。 */
  const projectZipName = useMemo(() => {
    const raw = odProjectName.trim() || (String(category) === HTML_REVIEW_TYPE ? 'html-review' : 'axure-prototype');
    const name = raw
      .replace(/[/\\:*?"<>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim() || 'axure-prototype';
    return `${name}.zip`;
  }, [odProjectName, category]);

  // 拉取当前 open-design 项目名称（用于"来自当前项目"显示 zip 文件名）。
  useEffect(() => {
    if (!open || !projectId) return;
    let cancelled = false;
    getProject(projectId)
      .then((proj) => {
        if (!cancelled && proj?.name) setOdProjectName(proj.name);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  // 组件卸载 / 关闭后不再写状态；关闭时清空表单，下次打开是干净初始态。
  useEffect(() => {
    aliveRef.current = open;
    if (!open) {
      setReUploadInfo(null);
      setUploading(false);
      setDescription('');
      setManuscriptSource('upload');
      setOdProjectName('');
      setExporting(false);
      setSubmitting(false);


      setFieldErrors({});
    }
  }, [open]);

  // Populate the HTML carrier from the existing review where UEDRO supplies it.
  useEffect(() => {
    if (!open) return;
    setCarrierType(initialCarrierType === 'h5' ? 'h5' : 'web');
    setH5Size(HTML_REVIEW_H5_SIZES.some((size) => size.value === initialH5Size)
      ? initialH5Size!
      : DEFAULT_HTML_REVIEW_H5_SIZE);
  }, [open, reviewId, initialCarrierType, initialH5Size]);

  // Esc 关闭。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!submitting && !exporting) onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, submitting, exporting]);

  /**
   * 重新上传评审稿（第一步）：multipart/form-data。
   * 字段 file + manuscriptId（已有稿件 ID）+ excelJson（固定空串）。
   * 上游返回 {manuscriptId, middleManuscriptId, reviewType, ...}。
   */
  async function handleUpload(file: File) {
    if (String(category) === HTML_REVIEW_TYPE && (!/\.zip$/i.test(file.name) || file.size >= 500 * 1024 * 1024)) {
      setFieldErrors({ upload: 'html评审请上传小于 500MB 的 ZIP 压缩包' });
      return;
    }
    setUploading(true);

    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('manuscriptId', manuscriptId);
      fd.append('excelJson', '');
        appendHtmlReviewUploadFields(fd, String(category), carrierType, h5Size);
      const resp = await fetch('/api/hik/uedro/reUploadManuscript', { method: 'POST', body: fd });
      const j = await resp.json().catch(() => null);
      if (!aliveRef.current) return;
      if (!resp.ok || !j?.ok) {
        notifyToast({ message: userFacingError(j?.error ?? j?.msg, t, 'feedback.uploadReviewFailed'), tone: 'error' });
        setReUploadInfo(null);
        return;
      }
      setReUploadInfo({ ...j.data, fileName: file.name });
      clearFieldError('upload');
    } catch (err: any) {
      if (!aliveRef.current) return;
      notifyToast({ message: userFacingError(err, t, 'feedback.uploadReviewFailed'), tone: 'error' });
    } finally {
      if (aliveRef.current) setUploading(false);
    }
  }

  /** 提交（第二步）：调 reUploadConfirm，传 manuscriptId + middleManuscriptId + description。 */
  async function handleSubmit() {


    const errs: Record<string, string> = {};
    if (!manuscriptId) {
      errs.upload = '缺少稿件 ID';
    }
    // "来自当前项目"时评审稿在提交时自动生成，无需校验；仅"上传"模式校验。
    if (manuscriptSource === 'upload' && !reUploadInfo?.middleManuscriptId) {
      errs.upload = '请上传评审稿';
    }
    if (Object.keys(errs).length) {
      setFieldErrors(errs);
      return;
    }
    // "上传"模式：校验已有 reUploadInfo 的类型一致性。
    if (
      manuscriptSource === 'upload' &&
      reUploadInfo?.reviewType &&
      String(reUploadInfo.reviewType) !== String(category)
    ) {
      setFieldErrors({ upload: '评审类型与上传评审稿格式不一致' });
      return;
    }

    // 第一步：拿到 middleManuscriptId。
    // - "上传"模式：直接用已有 reUploadInfo。
    // - "来自当前项目"模式：根据子类型导出任务 ZIP。
    setSubmitting(true);
    let middleManuscriptId = reUploadInfo?.middleManuscriptId ?? '';
    let finalManuscriptId = manuscriptId;

    if (manuscriptSource === 'project') {
      if (!projectId) {
        setFieldErrors({ upload: '无法获取当前任务' });
        setSubmitting(false);
        return;
      }
      setExporting(true);
      try {
        const result = String(category) === HTML_REVIEW_TYPE
          ? await exportProjectAsHtmlReviewZip({ projectId, projectName: odProjectName })
          : await exportProjectAsAxureZip({
            projectId, projectName: odProjectName, returnBlob: true,
            ...(String(category) === '1' ? { interactionReview: { workspaceContext } } : {}),
          });
        if (!result.ok) {
          notifyToast({ message: userFacingError(result.error, t, 'feedback.uploadReviewFailed'), tone: 'error' });
          setFieldErrors({ upload: userFacingError(result.error, t, 'feedback.uploadReviewFailed') });
          setSubmitting(false);
          return;
        }
        if (!result.blob || !result.zipName) {
          const msg = '生成评审稿 ZIP 失败：未生成文件';
          notifyToast({ message: msg, tone: 'error' });
          setFieldErrors({ upload: msg });
          setSubmitting(false);
          return;
        }
        // blob → File → reUpload 拿 middleManuscriptId。
        const file = new File([result.blob], `${result.zipName}.zip`, { type: 'application/zip' });
        const fd = new FormData();
        fd.append('file', file);
        fd.append('manuscriptId', manuscriptId);
        fd.append('excelJson', '');
        appendHtmlReviewUploadFields(fd, String(category), carrierType, h5Size);
        const upResp = await fetch('/api/hik/uedro/reUploadManuscript', { method: 'POST', body: fd });
        const upJson = await upResp.json().catch(() => null);
        if (!aliveRef.current) return;
        if (!upResp.ok || !upJson?.ok) {
          const msg = userFacingError(upJson?.error ?? upJson?.msg, t, 'feedback.uploadReviewFailed');
          notifyToast({ message: msg, tone: 'error' });
          setFieldErrors({ upload: msg });
          setSubmitting(false);
          return;
        }
        if (upJson.data?.reviewType && String(upJson.data.reviewType) !== String(category)) {
          setFieldErrors({ upload: '羽点识别的评审稿类型与当前评审不一致，请检查 ZIP 内容' });
          setSubmitting(false);
          return;
        }
        middleManuscriptId = upJson.data.middleManuscriptId;
        finalManuscriptId = upJson.data.manuscriptId || manuscriptId;
      } catch (err: any) {
        if (!aliveRef.current) return;
        const msg = userFacingError(err, t, 'feedback.uploadReviewFailed');
        notifyToast({ message: msg, tone: 'error' });
        setFieldErrors({ upload: msg });
        setSubmitting(false);
        return;
      } finally {
        if (aliveRef.current) setExporting(false);
      }
      if (!middleManuscriptId) {
        setFieldErrors({ upload: t('feedback.reviewUploadResultFailed') });
        setSubmitting(false);
        return;
      }
    } else {
      // "上传"模式：到这里 reUploadInfo 必非空。
      if (!reUploadInfo?.middleManuscriptId) return;
      middleManuscriptId = reUploadInfo.middleManuscriptId;
      finalManuscriptId = reUploadInfo.manuscriptId || manuscriptId;
    }

    // 第二步：reUploadConfirm。
    try {
      const resp = await fetch('/api/hik/uedro/reUploadConfirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          manuscriptId: finalManuscriptId,
          middleManuscriptId,
          description,
        }),
      });
      const j = await resp.json().catch(() => null);
      if (!aliveRef.current) return;
      if (!resp.ok || !j?.ok) {
        notifyToast({ message: userFacingError(j?.error ?? j?.msg, t, 'feedback.updateReviewFailed'), tone: 'error' });
        return;
      }
      notifyToast({ message: t('feedback.updated'), tone: 'success' });
      onClose();
    } catch (err: any) {
      if (!aliveRef.current) return;
      notifyToast({ message: userFacingError(err, t, 'feedback.updateReviewFailed'), tone: 'error' });
    } finally {
      if (aliveRef.current) setSubmitting(false);
    }
  }

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div data-dialog-backdrop=""
      className={styles.backdrop}
      role="presentation"
    >
      <div data-dialog-surface="standard" className={styles.shell} role="dialog" aria-modal="true">
        <div data-dialog-part="header" className={styles.head}>
          <div className={styles.headMain}>
            <div className={styles.kicker}>REVIEW · UEDRO</div>
            <h2 data-dialog-part="title" className={styles.title}>
              更新评审稿
            </h2>
            {reviewName ? (
              <p data-dialog-part="description" className={styles.subtitle}>
                {reviewName}
              </p>
            ) : null}
          </div>
          <button
            data-dialog-part="close"
            type="button"
            className={styles.closeBtn}
            onClick={onClose}
            aria-label="关闭"
            disabled={submitting || exporting}
          >
            ✕
          </button>
        </div>

        <div data-dialog-part="body" className={styles.body}>
          {/* 评审稿：来源切换 + 上传区，拖拽 / 点击选文件。 */}
          <div data-dialog-field="" className={styles.item}>
            <label data-dialog-part="label" className={styles.itemLabel}>
              评审稿 <span className={styles.req}>*</span>
            </label>
            <div className={styles.itemControl}>
              <div className={styles.uploadArea}>
                {/* 评审稿来源切换：上传 / 来自当前项目 */}
                <div className={styles.sourceToggle}>
                  <button
                    type="button"
                    className={`${styles.sourceBtn} ${manuscriptSource === 'upload' ? styles.sourceBtnActive : ''}`}
                    onClick={() => {
                      setManuscriptSource('upload');
                      clearFieldError('upload');
                    }}
                  >
                    上传
                  </button>
                  <button
                    type="button"
                    className={`${styles.sourceBtn} ${manuscriptSource === 'project' ? styles.sourceBtnActive : ''}`}
                    onClick={() => {
                      setManuscriptSource('project');
                      clearFieldError('upload');
                    }}
                  >
                    来自当前任务
                  </button>
                </div>
                {manuscriptSource === 'project' ? (
                  <div className={styles.uploadFileRow}>
                    <span className={styles.uploadFileName}>{projectZipName}</span>
                    {exporting ? <span className={styles.acSpinner} /> : null}
                  </div>
                ) : (
                  <UploadArea
                    hint={hint}
                    accept={fileAccept}
                    uploading={uploading}
                    uploadInfo={reUploadInfo}
                    onPick={handleUpload}
                    onRemove={() => {
                      setReUploadInfo(null);
                      clearFieldError('upload');
                    }}
                  />
                )}
              </div>
              <span className={styles.itemError}>{fieldErrors.upload || ''}</span>
            </div>
          </div>

          {String(category) === HTML_REVIEW_TYPE ? (
            <div data-dialog-field="" className={styles.item}>
              <label data-dialog-part="label" className={styles.itemLabel}>
                评审稿类型
              </label>
              <div className={styles.itemControl}>
                <div className={styles.carrierRow}>
                  <label className={styles.carrierOption}>
                    <input
                      type="radio"
                      name="html-review-update-carrier"
                      checked={carrierType === 'web'}
                      onChange={() => {
                        setCarrierType('web');
                        setReUploadInfo(null);
                        clearFieldError('upload');
                      }}
                    />
                    Web
                  </label>
                  <label className={styles.carrierOption}>
                    <input
                      type="radio"
                      name="html-review-update-carrier"
                      checked={carrierType === 'h5'}
                      onChange={() => {
                        setCarrierType('h5');
                        setReUploadInfo(null);
                        clearFieldError('upload');
                      }}
                    />
                    H5
                  </label>
                </div>
                {carrierType === 'h5' ? (
                  <select
                    aria-label="H5尺寸"
                    className={styles.carrierSelect}
                    value={h5Size}
                    onChange={(e) => {
                      setH5Size(e.target.value);
                      setReUploadInfo(null);
                      clearFieldError('upload');
                    }}
                  >
                    {HTML_REVIEW_H5_SIZES.map((size) => (
                      <option key={size.value} value={size.value}>
                        {size.label}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* 备注：多行文本，可空。 */}
          <div data-dialog-field="" className={styles.item}>
            <label data-dialog-part="label" className={styles.itemLabel}>
              备注
            </label>
            <div className={styles.itemControl}>
              <textarea
                data-dialog-control=""
                className={styles.textarea}
                placeholder="请输入备注"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div data-dialog-part="footer" className={styles.foot}>
          <div data-dialog-part="actions" className={styles.footActions}>
            <button
              type="button"
              className={styles.btn}
              onClick={onClose}
              disabled={submitting || exporting}
            >
              取消
            </button>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={() => void handleSubmit()}
              disabled={submitting || uploading || exporting}
            >
              {exporting ? '生成评审稿中…' : submitting ? '提交中…' : '确定'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** 评审稿上传区：拖拽 / 点击选文件，上传中显 spinner，成功后显文件名 + 替换 / 删除。 */
function UploadArea({
  hint,
  accept,
  uploading,
  uploadInfo,
  onPick,
  onRemove,
}: {
  hint: string;
  accept?: string;
  uploading: boolean;
  uploadInfo: ReUploadInfo | null;
  onPick: (file: File) => void;
  onRemove: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  function handleFiles(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    onPick(f);
  }

  if (uploadInfo?.middleManuscriptId && !uploading) {
    const name = uploadInfo.fileName || uploadInfo.manuscriptId;
    return (
      <div className={styles.uploadFileRow}>
        <span className={styles.uploadFileName}>{name}</span>
        <button type="button" className={styles.uploadReplace} onClick={() => inputRef.current?.click()}>
          替换
        </button>
        <button type="button" className={styles.uploadReplace} onClick={onRemove}>
          删除
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          style={{ display: 'none' }}
          onChange={(e) => handleFiles(e.target.files)}
        />
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        className={styles.uploadDrop}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          handleFiles(e.dataTransfer.files);
        }}
        disabled={uploading}
      >
        {uploading ? (
          <>
            <span className={styles.acSpinner} />
            <span>上传中…</span>
          </>
        ) : (
          <>
            <span className={styles.uploadIcon}>⬆</span>
            <span>{hint}</span>
            <span>点击或拖拽文件到此处</span>
          </>
        )}
      </button>
      <input
        ref={inputRef}
        type="file"
          accept={accept}
        style={{ display: 'none' }}
        onChange={(e) => handleFiles(e.target.files)}
      />
    </>
  );
}
