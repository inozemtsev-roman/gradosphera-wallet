import React, {
  memo, useCallback, useEffect, useRef, useState,
} from '../../lib/teact/teact';
import { getActions, withGlobal } from '../../global';

import type { TeactNode } from '../../lib/teact/teact';

import { ANIMATED_STICKER_BIG_SIZE_PX } from '../../config';
import { callApiWithThrow } from '../../api';
import buildClassName from '../../util/buildClassName';
import { copyTextToClipboard } from '../../util/clipboard';
import { fetchStoredTonWallet } from '../../api/common/accounts';
import { getInMemoryPassword } from '../../util/authApi/inMemoryPasswordStore';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';

import { selectCanRegisterPostQuantumKeys } from '../../global/selectors';
import { ANIMATED_STICKERS_PATHS } from '../ui/helpers/animatedAssets';
import { MAINNET_GLOBAL_ID } from '../../api/chains/ton/postQuantum';

import AnimatedIconWithPreview from '../ui/AnimatedIconWithPreview';
import Button from '../ui/Button';
import Modal from '../ui/Modal';
import PasswordForm from '../ui/PasswordForm';

import modalStyles from '../ui/Modal.module.scss';
import styles from './PostQuantumModal.module.scss';

export enum PQ_STEPS {
  generating = 0,
  confirm,
  success,
  viewInfo,
}

interface OwnProps {
  isOpen: boolean;
  onClose: VoidFunction;
  isInsideModal?: boolean;
  registrationData?: {
    wallet: string;
    networkGlobalId: number;
    mlHash: string;
    slhHash: string;
  };
}

interface StateProps {
  currentAccountId: string;
  canRegisterPostQuantumKeys: boolean;
}

interface ModalData {
  mlDsa44HashHex: string;
  slhDsaHashHex: string;
  fee: bigint;
  amount: bigint;
  transactionHash: string;
  error: string;
}

const INITIAL_DATA: ModalData = {
  mlDsa44HashHex: '',
  slhDsaHashHex: '',
  fee: 0n,
  amount: 0n,
  transactionHash: '',
  error: '',
};

function PostQuantumModal({
  isOpen,
  onClose,
  currentAccountId,
  canRegisterPostQuantumKeys,
  registrationData,
}: OwnProps & StateProps) {
  const { showNotification, setPqKeysRegistration } = getActions();

  const lang = useLang();

  const [data, setData] = useState<ModalData>(INITIAL_DATA);
  const [currentStep, setCurrentStep] = useState<PQ_STEPS>(PQ_STEPS.generating);
  const [isGenerating, setIsGenerating] = useState(false);
  const [hasPassword, setHasPassword] = useState<boolean | null>(null);

  // Store password for use in submission
  const passwordRef = useRef<string>('');
  // Store prepared data for retry when password is provided
  const preparedDataRef = useRef<{
    mlDsa44HashHex: string;
    slhDsaHashHex: string;
    fee: bigint;
    amount: bigint;
  } | null>(null);

  // Prepare keys with the given password — returns void but updates state
  const prepareKeys = useCallback(async (password: string) => {
    try {
      const result = await callApiWithThrow(
        'preparePostQuantumRegistration',
        currentAccountId,
        password,
      );

      if (result) {
        preparedDataRef.current = {
          mlDsa44HashHex: result.mlDsa44HashHex,
          slhDsaHashHex: result.slhDsaHashHex,
          fee: result.fee,
          amount: result.amount,
        };
        setData((prev: ModalData) => ({
          ...prev,
          mlDsa44HashHex: result.mlDsa44HashHex,
          slhDsaHashHex: result.slhDsaHashHex,
          fee: result.fee,
          amount: result.amount,
        }));
        setCurrentStep(PQ_STEPS.confirm);
      }
    } catch (err: any) {
      console.error('[PostQuantumModal] prepareKeys error:', err);
      const errorMessage = err?.message || err?.error?.message || lang('Post-Quantum Modal:prepareError');
      setData((prev: ModalData) => ({
        ...prev,
        error: errorMessage,
      }));
    } finally {
      setIsGenerating(false);
    }
  }, [currentAccountId]);

  // On modal open, check for password and prepare keys automatically if available
  useEffect(() => {
    if (!isOpen) {
      return;
    }

    // Reset state on open
    setData(INITIAL_DATA);
    setCurrentStep(PQ_STEPS.generating);
    setIsGenerating(true);
    setHasPassword(null);
    preparedDataRef.current = null;
    passwordRef.current = '';

    // If registration data is provided, show viewInfo step immediately
    if (registrationData) {
      setData((prev: ModalData) => ({
        ...prev,
        mlDsa44HashHex: registrationData.mlHash,
        slhDsaHashHex: registrationData.slhHash,
      }));
      setCurrentStep(PQ_STEPS.viewInfo);
      setIsGenerating(false);
      return;
    }

    let cancelled = false;

    // Check for in-memory password
    void getInMemoryPassword().then((password) => {
      if (cancelled) return;

      if (password) {
        setHasPassword(true);
        passwordRef.current = password;
        void prepareKeys(password).catch(() => {
          // Error is already handled inside prepareKeys
        });
      } else {
        setHasPassword(false);
        setIsGenerating(false);
      }
    }).catch((err) => {
      // If getInMemoryPassword throws an error
      if (!cancelled) {
        console.error('[PostQuantumModal] getInMemoryPassword error:', err);
        setHasPassword(false);
        setIsGenerating(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [isOpen, currentAccountId, prepareKeys, registrationData]);

  // Persist registration state to account settings after successful submission
  useEffect(() => {
    if (currentStep !== PQ_STEPS.success) {
      return;
    }
    if (!data.mlDsa44HashHex || !data.slhDsaHashHex) {
      return;
    }

    void fetchStoredTonWallet(currentAccountId).then(({ address }) => {
      setPqKeysRegistration({
        wallet: address,
        networkGlobalId: MAINNET_GLOBAL_ID,
        mlHash: data.mlDsa44HashHex,
        slhHash: data.slhDsaHashHex,
      });
    }).catch(() => {
      // Silently fail — registration will be detected via activity sync
    });
  }, [currentStep, data.mlDsa44HashHex, data.slhDsaHashHex, currentAccountId, setPqKeysRegistration, data]);

  const handleConfirm = useLastCallback(async () => {
    setIsGenerating(true);
    setData((prev: ModalData) => ({ ...prev, error: '' }));

    try {
      const result = await callApiWithThrow(
        'submitPostQuantumRegistration',
        currentAccountId,
        passwordRef.current,
        data.mlDsa44HashHex,
        data.slhDsaHashHex,
      );

      if (result) {
        setData((prev: ModalData) => ({
          ...prev,
          transactionHash: result.transactionHash,
        }));
        setCurrentStep(PQ_STEPS.success);
      }
    } catch (err: any) {
      setData((prev: ModalData) => ({
        ...prev,
        error: err.message || lang('Post-Quantum Modal:submitError'),
      }));
    } finally {
      setIsGenerating(false);
    }
  });

  const handlePasswordSubmit = useLastCallback(async (password: string) => {
    passwordRef.current = password;
    setHasPassword(true);
    setIsGenerating(true);

    // Await prepareKeys to ensure state updates propagate
    await prepareKeys(password);
  });

  const handleClose = useLastCallback(() => {
    onClose();
  });

  const handleCopyHash = useLastCallback((hash: string, label: string) => {
    void copyTextToClipboard(hash);
    showNotification({ message: label, icon: 'icon-copy' });
  });

  if (!canRegisterPostQuantumKeys) {
    return undefined;
  }

  function renderContent(): TeactNode {
    switch (currentStep) {
      case PQ_STEPS.generating:
        return renderGeneratingStep();
      case PQ_STEPS.confirm:
        return renderConfirmStep();
      case PQ_STEPS.success:
        return renderSuccessStep();
      case PQ_STEPS.viewInfo:
        return renderViewInfoStep();
      default:
        return undefined;
    }
  }

  function renderGeneratingStep(): TeactNode {
    return (
      <div className={buildClassName(modalStyles.transitionContent, styles.stepContent, styles.confirmStep)}>
        <div className={styles.header}>
          <Button
            isRound
            className={modalStyles.closeButton}
            ariaLabel={lang('Close')}
            onClick={handleClose}
          >
            <i className={buildClassName(modalStyles.closeIcon, 'icon-close')} aria-hidden />
          </Button>
          <span className={styles.title}>{lang('Post-Quantum Keys')}</span>
        </div>
        <AnimatedIconWithPreview
          tgsUrl={ANIMATED_STICKERS_PATHS.guard}
          previewUrl={ANIMATED_STICKERS_PATHS.guardPreview}
          play
          size={ANIMATED_STICKER_BIG_SIZE_PX}
          nonInteractive
          noLoop={false}
          className={styles.sticker}
        />
        <p className={styles.description}>
          {lang('Post-Quantum Keys Description')}
        </p>
        {hasPassword === false ? (
          <>
            <div className={styles.generating}>
              <i className={buildClassName(styles.spinner, 'icon-loading')} aria-hidden />
              <span>{lang('Post-Quantum Modal:generating')}</span>
            </div>
            <div className={styles.passwordFormContainer}>
              <PasswordForm
                isActive={isOpen && currentStep === PQ_STEPS.generating}
                isLoading={isGenerating}
                operationType="pqRegister"
                submitLabel={lang('Post-Quantum Modal:signAndPublish')}
                onCancel={handleClose}
                onSubmit={handlePasswordSubmit}
                onUpdate={() => {}}
              />
            </div>
          </>
        ) : (
          <div className={styles.generating}>
            <i className={buildClassName(styles.spinner, 'icon-loading')} aria-hidden />
            <span>{lang('Post-Quantum Modal:generating')}</span>
          </div>
        )}
        {data.error && (
          <div className={styles.error}>{data.error}</div>
        )}
      </div>
    );
  }

  function renderConfirmStep(): TeactNode {
    const { mlDsa44HashHex, slhDsaHashHex, fee, amount } = data;

    return (
      <div className={buildClassName(modalStyles.transitionContent, styles.stepContent, styles.confirmStep)}>
        <div className={styles.header}>
          <Button
            isRound
            className={modalStyles.closeButton}
            ariaLabel={lang('Close')}
            onClick={handleClose}
          >
            <i className={buildClassName(modalStyles.closeIcon, 'icon-close')} aria-hidden />
          </Button>
          <span className={styles.title}>{lang('Post-Quantum Keys')}</span>
        </div>
        <AnimatedIconWithPreview
          tgsUrl={ANIMATED_STICKERS_PATHS.guard}
          previewUrl={ANIMATED_STICKERS_PATHS.guardPreview}
          play
          size={ANIMATED_STICKER_BIG_SIZE_PX}
          nonInteractive
          noLoop={false}
          className={styles.sticker}
        />
        <p className={styles.description}>
          {lang('Post-Quantum Keys Description')}
        </p>
        <div className={styles.hashSection}>
          <div className={styles.hashBlock}>
            <div className={styles.hashLabel}>{lang('Post-Quantum Modal:mlDsa44Hash')}</div>
            <div className={styles.hashValueContainer}>
              <code className={styles.hashValue}>{mlDsa44HashHex}</code>
              <button
                type="button"
                className={styles.copyButton}
                onClick={() => handleCopyHash(mlDsa44HashHex, lang('Post-Quantum Modal:copyHash'))}
                aria-label={lang('Post-Quantum Modal:copyHash')}
              >
                <i className="icon-copy" aria-hidden />
              </button>
            </div>
          </div>
          <div className={styles.hashBlock}>
            <div className={styles.hashLabel}>{lang('Post-Quantum Modal:slhDsaHash')}</div>
            <div className={styles.hashValueContainer}>
              <code className={styles.hashValue}>{slhDsaHashHex}</code>
              <button
                type="button"
                className={styles.copyButton}
                onClick={() => handleCopyHash(slhDsaHashHex, lang('Post-Quantum Modal:copyHash'))}
                aria-label={lang('Post-Quantum Modal:copyHash')}
              >
                <i className="icon-copy" aria-hidden />
              </button>
            </div>
          </div>
        </div>
        <div className={styles.txInfo}>
          <div className={styles.txInfoRow}>
            <span>{lang('Post-Quantum Modal:recipient')}</span>
            <span className={styles.txInfoValue}>{lang('Post-Quantum Modal:recipient_value')}</span>
          </div>
          <div className={styles.txInfoRow}>
            <span>{lang('Post-Quantum Modal:amount')}</span>
            <span className={styles.txInfoValue}>{formatTon(amount)} TON</span>
          </div>
          <div className={styles.txInfoRow}>
            <span>{lang('Post-Quantum Modal:fee')}</span>
            <span className={styles.txInfoValue}>{formatTon(fee)} TON</span>
          </div>
        </div>
        {data.error && (
          <div className={styles.error}>{data.error}</div>
        )}
        <div className={buildClassName(modalStyles.buttons, styles.buttons)}>
          <Button
            className={modalStyles.button}
            onClick={handleClose}
          >
            {lang('Cancel')}
          </Button>
          <Button
            isPrimary
            className={modalStyles.button}
            isDisabled={isGenerating}
            onClick={handleConfirm}
          >
            {isGenerating ? '...' : lang('Post-Quantum Modal:signAndPublish')}
          </Button>
        </div>
      </div>
    );
  }

  function renderSuccessStep(): TeactNode {
    return (
      <div className={buildClassName(modalStyles.transitionContent, styles.stepContent)}>
        <div className={styles.header}>
          <Button
            isRound
            className={modalStyles.closeButton}
            ariaLabel={lang('Close')}
            onClick={handleClose}
          >
            <i className={buildClassName(modalStyles.closeIcon, 'icon-close')} aria-hidden />
          </Button>
          <span className={styles.title}>{lang('Post-Quantum Keys')}</span>
        </div>
        <AnimatedIconWithPreview
          tgsUrl={ANIMATED_STICKERS_PATHS.yeee}
          previewUrl={ANIMATED_STICKERS_PATHS.yeeePreview}
          play
          size={ANIMATED_STICKER_BIG_SIZE_PX}
          nonInteractive
          noLoop={false}
          className={styles.sticker}
        />
        <p className={styles.successText}>
          {lang('Post-Quantum Modal:success')}
        </p>
        <div className={buildClassName(modalStyles.buttons, styles.buttons)}>
          <Button
            isPrimary
            className={modalStyles.button}
            onClick={handleClose}
          >
            {lang('Close')}
          </Button>
        </div>
      </div>
    );
  }

  function renderViewInfoStep(): TeactNode {
    const { mlDsa44HashHex, slhDsaHashHex } = data;

    return (
      <div className={buildClassName(modalStyles.transitionContent, styles.stepContent)}>
        <div className={styles.header}>
          <Button
            isRound
            className={modalStyles.closeButton}
            ariaLabel={lang('Close')}
            onClick={handleClose}
          >
            <i className={buildClassName(modalStyles.closeIcon, 'icon-close')} aria-hidden />
          </Button>
          <span className={styles.title}>{lang('Post-Quantum Keys')}</span>
        </div>
        <AnimatedIconWithPreview
          tgsUrl={ANIMATED_STICKERS_PATHS.yeee}
          previewUrl={ANIMATED_STICKERS_PATHS.yeeePreview}
          play
          size={ANIMATED_STICKER_BIG_SIZE_PX}
          nonInteractive
          noLoop={false}
          className={styles.sticker}
        />
        <p className={styles.successText}>
          {lang('Post-Quantum Modal:success')}
        </p>
        <div className={styles.hashSection}>
          <div className={styles.hashBlock}>
            <div className={styles.hashLabel}>{lang('Post-Quantum Modal:mlDsa44Hash')}</div>
            <div className={styles.hashValueContainer}>
              <code className={styles.hashValue}>{mlDsa44HashHex}</code>
              <button
                type="button"
                className={styles.copyButton}
                onClick={() => handleCopyHash(mlDsa44HashHex, lang('Post-Quantum Modal:copyHash'))}
                aria-label={lang('Post-Quantum Modal:copyHash')}
              >
                <i className="icon-copy" aria-hidden />
              </button>
            </div>
          </div>
          <div className={styles.hashBlock}>
            <div className={styles.hashLabel}>{lang('Post-Quantum Modal:slhDsaHash')}</div>
            <div className={styles.hashValueContainer}>
              <code className={styles.hashValue}>{slhDsaHashHex}</code>
              <button
                type="button"
                className={styles.copyButton}
                onClick={() => handleCopyHash(slhDsaHashHex, lang('Post-Quantum Modal:copyHash'))}
                aria-label={lang('Post-Quantum Modal:copyHash')}
              >
                <i className="icon-copy" aria-hidden />
              </button>
            </div>
          </div>
        </div>
        <div className={buildClassName(modalStyles.buttons, styles.buttons)}>
          <Button
            isPrimary
            className={modalStyles.button}
            onClick={handleClose}
          >
            {lang('Close')}
          </Button>
        </div>
      </div>
    );
  }

  function formatTon(nanoton: bigint): string {
    const whole = nanoton / 1_000_000_000n;
    const frac = nanoton % 1_000_000_000n;
    const fracStr = frac.toString().padStart(9, '0');
    return `${whole}.${fracStr.slice(0, 3)}`;
  }

  return (
    <Modal
      isOpen={isOpen}
      isCompact
      onClose={handleClose}
    >
      {renderContent()}
    </Modal>
  );
}

export default memo(withGlobal<OwnProps>((global): StateProps => {
  return {
    currentAccountId: global.currentAccountId!,
    canRegisterPostQuantumKeys: selectCanRegisterPostQuantumKeys(global),
  };
})(PostQuantumModal));
