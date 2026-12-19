import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Descriptions,
  Popconfirm,
  Row,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import {
  ReloadOutlined,
  RollbackOutlined,
  SaveOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { apiErrorMessage, settingsApi } from '../api/client';
import { useAuth } from '../context/AuthContext';
import {
  deriveSearchBudgetSeconds,
  MAX_OPTIMIZATION_CEILING_SECONDS,
  ScopedSettingsResponse,
  SettingAuditLogItem,
  SettingsGroupKey,
} from '../types/settings';
import { SettingsAuditLogCard } from '../components/settings/SettingsAuditLogCard';
import { LoadRestrictionZonesCard } from '../components/settings/LoadRestrictionZonesCard';
import { TransportSettingsCard } from '../components/settings/TransportSettingsCard';
import { DriverPaySettingsCard } from '../components/settings/DriverPaySettingsCard';
import {
  SettingsDraftState,
  SettingsGroupsForm,
} from '../components/settings/SettingsGroupsForm';

const { Title, Text } = Typography;

const TIME_HH_MM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

function buildDraftFromResponse(data: ScopedSettingsResponse): SettingsDraftState {
  const isBranch = Boolean(data.branch);
  const stopMode = data.effective.optimization.stopMode ?? 'CONVERGENCE';
  const maxTimeSeconds =
    stopMode === 'FIXED_CEILING'
      ? data.effective.optimization.maxTimeSeconds
      : MAX_OPTIMIZATION_CEILING_SECONDS;
  return {
    overrides: isBranch
      ? { ...data.effective.overrides }
      : { stacking: false, optimization: false, costPenalty: false },
    stacking: { ...data.effective.stacking },
    optimization: {
      ...data.effective.optimization,
      maxTimeSeconds,
      stopMode,
      earlyStopPatience:
        stopMode === 'FIXED_CEILING' ? 0 : (data.effective.optimization.earlyStopPatience || 3),
      convergencePatienceSeconds:
        stopMode === 'FIXED_CEILING' ? null : (data.effective.optimization.convergencePatienceSeconds ?? null),
      defaultSearchBudgetSeconds:
        stopMode === 'FIXED_CEILING' ? deriveSearchBudgetSeconds(maxTimeSeconds) : 0,
    },
    costPenalty: { ...data.effective.costPenalty },
  };
}

function validateDraft(
  scopeType: 'COMPANY' | 'BRANCH',
  draft: SettingsDraftState,
): string | null {
  const checkOptimization = scopeType === 'COMPANY' || draft.overrides.optimization;
  if (checkOptimization && draft.optimization.enforceWeightBalance &&
    draft.optimization.maxLateralImbalancePercent == null &&
    draft.optimization.maxLongitudinalImbalancePercent == null) {
    return 'Nhập ít nhất một ngưỡng lệch tải khi bật giới hạn bắt buộc.';
  }
  if (
    checkOptimization &&
    draft.optimization.stopMode === 'FIXED_CEILING' &&
    draft.optimization.defaultSearchBudgetSeconds > draft.optimization.maxTimeSeconds
  ) {
    return 'Ngân sách tìm kiếm mặc định không được lớn hơn trần thời gian tối ưu tối đa.';
  }
  if (
    checkOptimization &&
    (draft.optimization.stopMode ?? 'CONVERGENCE') === 'CONVERGENCE' &&
    ((draft.optimization.earlyStopPatience ?? 3) < 1 || (draft.optimization.earlyStopPatience ?? 3) > 50)
  ) {
    return 'Ngưỡng kiên nhẫn hội tụ phải nằm trong khoảng 1 đến 50 mức.';
  }
  if (
    checkOptimization &&
    (draft.optimization.stopMode ?? 'CONVERGENCE') === 'CONVERGENCE' &&
    draft.optimization.convergencePatienceSeconds != null &&
    (draft.optimization.convergencePatienceSeconds < 5 || draft.optimization.convergencePatienceSeconds > 600)
  ) {
    return 'Trần dừng sớm ở pha ALNS phải nằm trong khoảng 5 đến 600 giây.';
  }

  const checkCost = scopeType === 'COMPANY' || draft.overrides.costPenalty;
  if (checkCost) {
    if (
      !TIME_HH_MM_REGEX.test(draft.costPenalty.workStartTime) ||
      !TIME_HH_MM_REGEX.test(draft.costPenalty.workEndTime)
    ) {
      return 'Giờ bắt đầu và kết thúc ca phải đúng định dạng HH:mm (ví dụ 08:00 - 17:00).';
    }
    const [sh, sm] = draft.costPenalty.workStartTime.split(':').map(Number);
    const [eh, em] = draft.costPenalty.workEndTime.split(':').map(Number);
    if (sh * 60 + sm >= eh * 60 + em) {
      return 'Giờ bắt đầu ca phải trước giờ kết thúc ca.';
    }
  }
  return null;
}

const SettingsPage: React.FC = () => {
  const { message } = App.useApp();
  const { user, can, branchId } = useAuth();
  const canManage = can('settings.manage');
  const branches = user?.branches.filter(branch =>
    (!branchId || branch.id === branchId) && can('settings.read', { branchId: branch.id })) ?? [];
  const scopeOptions = [
    ...(user?.companyScope ? [{ value: 'COMPANY', label: 'Mặc định toàn công ty' }] : []),
    ...branches.map(branch => ({ value: branch.id, label: `${branch.code} — ${branch.name}` })),
  ];
  const [requestedScope, setRequestedScope] = useState<string>();
  const selectedScope = scopeOptions.find(option => option.value === requestedScope)?.value
    ?? (branchId && branches.some(branch => branch.id === branchId) ? branchId : scopeOptions[0]?.value);
  const [scopedData, setScopedData] = useState<ScopedSettingsResponse | null>(null);
  const [draft, setDraft] = useState<SettingsDraftState | null>(null);
  const [baselineJson, setBaselineJson] = useState<string>('');

  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const [auditItems, setAuditItems] = useState<SettingAuditLogItem[]>([]);
  const [auditTotal, setAuditTotal] = useState<number>(0);
  const [auditPage, setAuditPage] = useState<number>(1);
  const [auditPageSize] = useState<number>(10);
  const [loadingAudit, setLoadingAudit] = useState<boolean>(false);
  const settingsRequest = useRef(0);
  const auditRequest = useRef(0);

  const scopeType: 'COMPANY' | 'BRANCH' =
    selectedScope === 'COMPANY' ? 'COMPANY' : 'BRANCH';
  const selectedBranchId = scopeType === 'BRANCH' ? selectedScope : undefined;

  const isDirty = useMemo(() => {
    if (!draft || !baselineJson) return false;
    return JSON.stringify(draft) !== baselineJson;
  }, [draft, baselineJson]);

  const loadSettings = useCallback(
    async (scope: string) => {
      const request = ++settingsRequest.current;
      setLoading(true);
      setScopedData(null);
      setDraft(null);
      setBaselineJson('');
      setLoadError(null);
      setConflictError(null);
      setValidationError(null);
      try {
        const res =
          scope === 'COMPANY'
            ? await settingsApi.getCompany()
            : await settingsApi.getBranch(scope);
        if (request !== settingsRequest.current) return;
        const nextDraft = buildDraftFromResponse(res.data);
        setScopedData(res.data);
        setDraft(nextDraft);
        setBaselineJson(JSON.stringify(nextDraft));
      } catch (err) {
        if (request === settingsRequest.current) setLoadError(apiErrorMessage(err));
      } finally {
        if (request === settingsRequest.current) setLoading(false);
      }
    },
    [],
  );

  const loadAuditLogs = useCallback(
    async (branchId: string | undefined, page: number) => {
      const request = ++auditRequest.current;
      setLoadingAudit(true);
      try {
        const res = await settingsApi.getAuditLogs({
          branchId,
          page,
          pageSize: auditPageSize,
        });
        if (request !== auditRequest.current) return;
        setAuditItems(res.data.items);
        setAuditTotal(res.data.total);
      } catch {
        // Non-blocking audit fetch failure
      } finally {
        if (request === auditRequest.current) setLoadingAudit(false);
      }
    },
    [auditPageSize],
  );

  useEffect(() => {
    if (!selectedScope) return;
    const settingsSequence = settingsRequest, auditSequence = auditRequest;
    setAuditItems([]);
    setAuditTotal(0);
    void loadSettings(selectedScope);
    setAuditPage(1);
    void loadAuditLogs(selectedBranchId, 1);
    return () => { settingsSequence.current++; auditSequence.current++; };
  }, [selectedScope, selectedBranchId, loadSettings, loadAuditLogs]);

  const handleToggleOverride = (group: SettingsGroupKey, checked: boolean) => {
    if (!scopedData) return;
    setValidationError(null);
    const companyOpt = scopedData.company.optimization;
    const companyStopMode = companyOpt.stopMode ?? 'CONVERGENCE';
    const companyMaxTimeSeconds =
      companyStopMode === 'FIXED_CEILING'
        ? companyOpt.maxTimeSeconds
        : MAX_OPTIMIZATION_CEILING_SECONDS;
    const normalizedCompanyOptimization = {
      ...companyOpt,
      maxTimeSeconds: companyMaxTimeSeconds,
      stopMode: companyStopMode,
      earlyStopPatience: companyStopMode === 'FIXED_CEILING' ? 0 : (companyOpt.earlyStopPatience || 3),
      convergencePatienceSeconds:
        companyStopMode === 'FIXED_CEILING' ? null : (companyOpt.convergencePatienceSeconds ?? null),
      defaultSearchBudgetSeconds:
        companyStopMode === 'FIXED_CEILING'
          ? deriveSearchBudgetSeconds(companyMaxTimeSeconds)
          : 0,
    };
    setDraft((prev) => {
      if (!prev) return prev;
      if (checked) {
        return {
          ...prev,
          overrides: { ...prev.overrides, [group]: true },
          stacking:
            group === 'stacking' ? { ...scopedData.company.stacking } : prev.stacking,
          optimization:
            group === 'optimization'
              ? normalizedCompanyOptimization
              : prev.optimization,
          costPenalty:
            group === 'costPenalty'
              ? { ...scopedData.company.costPenalty }
              : prev.costPenalty,
        };
      }
      return {
        ...prev,
        overrides: { ...prev.overrides, [group]: false },
        stacking:
          group === 'stacking' ? { ...scopedData.company.stacking } : prev.stacking,
        optimization:
          group === 'optimization'
            ? normalizedCompanyOptimization
            : prev.optimization,
        costPenalty:
          group === 'costPenalty'
            ? { ...scopedData.company.costPenalty }
            : prev.costPenalty,
      };
    });
  };

  const applySavedResponse = (data: ScopedSettingsResponse, successText: string) => {
    const nextDraft = buildDraftFromResponse(data);
    setScopedData(data);
    setDraft(nextDraft);
    setBaselineJson(JSON.stringify(nextDraft));
    setConflictError(null);
    setValidationError(null);
    message.success(successText);
    void loadAuditLogs(selectedBranchId, 1);
    setAuditPage(1);
  };

  const handleSave = async () => {
    if (!scopedData || !draft || !canManage) return;
    const errMsg = validateDraft(scopeType, draft);
    if (errMsg) {
      setValidationError(errMsg);
      return;
    }

    setSaving(true);
    setConflictError(null);
    setValidationError(null);
    const optimizationPayload =
      (draft.optimization.stopMode ?? 'CONVERGENCE') === 'CONVERGENCE'
        ? {
            ...draft.optimization,
            stopMode: 'CONVERGENCE' as const,
            convergencePatienceSeconds: draft.optimization.convergencePatienceSeconds ?? null,
            defaultSearchBudgetSeconds: 0,
            maxTimeSeconds: MAX_OPTIMIZATION_CEILING_SECONDS,
          }
        : {
            ...draft.optimization,
            convergencePatienceSeconds: null,
          };
    try {
      if (scopeType === 'COMPANY') {
        const res = await settingsApi.updateCompany({
          expectedVersion: scopedData.company.version,
          stacking: draft.stacking,
          optimization: optimizationPayload,
          costPenalty: draft.costPenalty,
        });
        applySavedResponse(res.data, 'Đã lưu cấu hình mặc định toàn công ty.');
      } else if (selectedBranchId && scopedData.branch) {
        const res = await settingsApi.updateBranch(selectedBranchId, {
          expectedVersion: scopedData.branch.version,
          overrideStacking: draft.overrides.stacking,
          ...(draft.overrides.stacking ? { stacking: draft.stacking } : {}),
          overrideOptimization: draft.overrides.optimization,
          ...(draft.overrides.optimization ? { optimization: optimizationPayload } : {}),
          overrideCostPenalty: draft.overrides.costPenalty,
          ...(draft.overrides.costPenalty ? { costPenalty: draft.costPenalty } : {}),
        });
        applySavedResponse(
          res.data,
          `Đã lưu cấu hình riêng cho chi nhánh ${scopedData.branch.branchName}.`,
        );
      }
    } catch (err: unknown) {
      const status =
        typeof err === 'object' &&
        err !== null &&
        'response' in err &&
        (err as { response?: { status?: number } }).response?.status;
      if (status === 409) {
        setConflictError(
          'Phiên bản cấu hình đã thay đổi bởi người dùng khác. Hãy tải lại dữ liệu mới nhất trước khi lưu.',
        );
      } else {
        message.error(apiErrorMessage(err));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleResetBranch = async () => {
    if (!selectedBranchId || !scopedData?.branch || !canManage) return;
    setSaving(true);
    setConflictError(null);
    try {
      const res = await settingsApi.resetBranchOverrides(selectedBranchId, {
        expectedVersion: scopedData.branch.version,
      });
      applySavedResponse(
        res.data,
        `Đã khôi phục toàn bộ cấu hình chi nhánh ${scopedData.branch.branchName} về mặc định công ty.`,
      );
    } catch (err: unknown) {
      const status =
        typeof err === 'object' &&
        err !== null &&
        'response' in err &&
        (err as { response?: { status?: number } }).response?.status;
      if (status === 409) {
        setConflictError(
          'Phiên bản cấu hình đã thay đổi bởi người dùng khác. Hãy tải lại trước khi khôi phục.',
        );
      } else {
        message.error(apiErrorMessage(err));
      }
    } finally {
      setSaving(false);
    }
  };

  const hasBranchOverrides = Boolean(
    scopedData?.branch &&
      (draft?.overrides.stacking ||
        draft?.overrides.optimization ||
        draft?.overrides.costPenalty),
  );

  if (!selectedScope) return <Alert type="warning" message="Chưa có phạm vi cấu hình được cấp." />;

  return (
    <Space direction="vertical" size={16} style={{ width: '100%', paddingBottom: 32 }}>
      <Card>
        <Row justify="space-between" align="middle" gutter={[16, 16]}>
          <Col xs={24} lg={14}>
            <Space align="start" size={12}>
              <SettingOutlined style={{ fontSize: 24, marginTop: 4, color: '#1677ff' }} />
              <div>
                <Space wrap align="center">
                  <Title level={3} style={{ margin: 0 }}>
                    {canManage ? 'Cấu hình hệ thống' : 'Cấu hình áp dụng'}
                  </Title>
                  {canManage ? (
                    <Tag color="green">Quyền chỉnh sửa (Admin)</Tag>
                  ) : (
                    <Tag>Chỉ xem</Tag>
                  )}
                  {isDirty && <Tag color="orange">Có thay đổi chưa lưu</Tag>}
                </Space>
                <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
                  Thiết lập chính sách xếp chồng, giới hạn tối ưu và chi phí vận hành áp dụng thống nhất từ PostgreSQL.
                </Text>
              </div>
            </Space>
          </Col>

          <Col xs={24} lg={10} style={{ textAlign: 'right' }}>
            <Space wrap>
              {scopeOptions.length === 1 ? <Tag>{scopeOptions[0].label}</Tag> : <Select
                aria-label="Chọn phạm vi cấu hình"
                value={selectedScope}
                style={{ minWidth: 260, textAlign: 'left' }}
                disabled={saving}
                onChange={setRequestedScope}
                options={scopeOptions}
              />}

              <Button
                icon={<ReloadOutlined />}
                loading={loading}
                disabled={saving}
                onClick={() => {
                  void loadSettings(selectedScope);
                  void loadAuditLogs(selectedBranchId, auditPage);
                }}
              >
                Tải lại
              </Button>

              {canManage && scopeType === 'BRANCH' && hasBranchOverrides && (
                <Popconfirm
                  title="Khôi phục toàn bộ nhóm về mặc định công ty?"
                  description="Tất cả ghi đè riêng của chi nhánh sẽ bị xóa và kế thừa lại từ công ty."
                  okText="Khôi phục"
                  cancelText="Hủy"
                  onConfirm={handleResetBranch}
                >
                  <Button icon={<RollbackOutlined />} disabled={saving || loading}>
                    Khôi phục mặc định công ty
                  </Button>
                </Popconfirm>
              )}

              {canManage && (
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  loading={saving}
                  disabled={loading || !draft || !isDirty}
                  onClick={handleSave}
                >
                  Lưu thay đổi
                </Button>
              )}
            </Space>
          </Col>
        </Row>
      </Card>

      {!canManage && (
        <Alert
          type="info"
          showIcon
          message="Bạn đang ở chế độ chỉ xem"
          description="Các thông số hiển thị đang áp dụng cho chi nhánh được cấp."
        />
      )}

      {loadError && (
        <Alert
          type="error"
          showIcon
          message="Không tải được cấu hình chung"
          description={loadError}
          action={
            <Button size="small" onClick={() => void loadSettings(selectedScope)}>
              Thử lại
            </Button>
          }
        />
      )}

      {conflictError && (
        <Alert
          type="warning"
          showIcon
          message="Xung đột phiên bản cập nhật (409 Conflict)"
          description={conflictError}
          action={
            <Button size="small" type="primary" onClick={() => void loadSettings(selectedScope)}>
              Tải lại bản mới
            </Button>
          }
        />
      )}

      {validationError && (
        <Alert type="error" showIcon message="Dữ liệu chưa hợp lệ" description={validationError} />
      )}

      {loading && !draft ? (
        <Card>
          <div style={{ padding: 48, textAlign: 'center' }}>
            <Spin size="large" />
            <Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
              Đang tải cấu hình hệ thống...
            </Text>
          </div>
        </Card>
      ) : null}

      {scopedData && draft && (
        <>
          <Card size="small">
            <Descriptions size="small" column={{ xs: 1, sm: 2, lg: 4 }}>
              <Descriptions.Item label="Phiên bản hiệu lực">
                <Tag color="blue">{scopedData.effective.policyVersion}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="Nguồn xếp chồng">
                <Tag color={scopedData.effective.sources.stacking === 'BRANCH' ? 'gold' : 'geekblue'}>
                  {scopedData.effective.sources.stacking === 'BRANCH' ? 'Chi nhánh' : 'Công ty'}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label="Nguồn tối ưu">
                <Tag color={scopedData.effective.sources.optimization === 'BRANCH' ? 'gold' : 'geekblue'}>
                  {scopedData.effective.sources.optimization === 'BRANCH' ? 'Chi nhánh' : 'Công ty'}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label="Nguồn chi phí & phạt">
                <Tag color={scopedData.effective.sources.costPenalty === 'BRANCH' ? 'gold' : 'geekblue'}>
                  {scopedData.effective.sources.costPenalty === 'BRANCH' ? 'Chi nhánh' : 'Công ty'}
                </Tag>
              </Descriptions.Item>
            </Descriptions>
            <Text type="secondary" style={{ fontSize: 12 }}>
              Các chuyến đã phát hành giữ nguyên snapshot chính sách lúc lập kế hoạch; mọi lượt tối ưu và chuyến lập mới sau khi lưu sẽ áp dụng ngay cấu hình hiện hành.
            </Text>
          </Card>

          <SettingsGroupsForm
            scopeType={scopeType}
            canManage={canManage}
            loading={loading || saving}
            companyDefaults={scopedData.company}
            draft={draft}
            onChangeDraft={(updater) => {
              setValidationError(null);
              setDraft((prev) => (prev ? updater(prev) : prev));
            }}
            onToggleOverride={handleToggleOverride}
          />

          {selectedBranchId && selectedBranchId !== 'COMPANY' && (
            <LoadRestrictionZonesCard
              branchId={selectedBranchId}
              branchName={branches.find((b) => b.id === selectedBranchId)?.name}
              canManage={canManage}
            />
          )}

          {scopeType === 'COMPANY' && <TransportSettingsCard canManage={canManage} />}
          {scopeType === 'COMPANY' && canManage && <DriverPaySettingsCard />}

          <SettingsAuditLogCard
            items={auditItems}
            total={auditTotal}
            page={auditPage}
            pageSize={auditPageSize}
            loading={loadingAudit}
            onPageChange={(nextPage) => {
              setAuditPage(nextPage);
              void loadAuditLogs(selectedBranchId, nextPage);
            }}
          />
        </>
      )}
    </Space>
  );
};

export default SettingsPage;
