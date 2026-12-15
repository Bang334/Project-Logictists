import React from 'react';
import {
  Alert,
  Card,
  Checkbox,
  Col,
  Divider,
  Input,
  InputNumber,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd';
import {
  CostPenaltySettings,
  deriveSearchBudgetSeconds,
  OptimizationSettings,
  STACKING_OWNER_MODE_LABELS,
  SettingsGroupKey,
  StackingOwnerMode,
  StackingSettings,
} from '../../types/settings';

const { Text } = Typography;

export interface SettingsDraftState {
  overrides: {
    stacking: boolean;
    optimization: boolean;
    costPenalty: boolean;
  };
  stacking: StackingSettings;
  optimization: OptimizationSettings;
  costPenalty: CostPenaltySettings;
}

interface SettingsGroupsFormProps {
  scopeType: 'COMPANY' | 'BRANCH';
  canManage: boolean;
  loading: boolean;
  companyDefaults: {
    stacking: StackingSettings;
    optimization: OptimizationSettings;
    costPenalty: CostPenaltySettings;
  };
  draft: SettingsDraftState;
  onChangeDraft: (updater: (prev: SettingsDraftState) => SettingsDraftState) => void;
  onToggleOverride?: (group: SettingsGroupKey, checked: boolean) => void;
}

function renderScopeBadge(scopeType: 'COMPANY' | 'BRANCH', isOverridden: boolean) {
  if (scopeType === 'COMPANY') {
    return <Tag color="geekblue">Mặc định toàn công ty</Tag>;
  }
  return isOverridden ? (
    <Tag color="gold">Đang ghi đè riêng chi nhánh</Tag>
  ) : (
    <Tag color="blue">Kế thừa mặc định công ty</Tag>
  );
}

export const SettingsGroupsForm: React.FC<SettingsGroupsFormProps> = ({
  scopeType,
  canManage,
  loading,
  companyDefaults,
  draft,
  onChangeDraft,
  onToggleOverride,
}) => {
  const isStackingEditable =
    canManage && !loading && (scopeType === 'COMPANY' || draft.overrides.stacking);
  const isOptimizationEditable =
    canManage && !loading && (scopeType === 'COMPANY' || draft.overrides.optimization);
  const isCostEditable =
    canManage && !loading && (scopeType === 'COMPANY' || draft.overrides.costPenalty);

  const displayedStacking =
    scopeType === 'BRANCH' && !draft.overrides.stacking
      ? companyDefaults.stacking
      : draft.stacking;
  const displayedOptimization =
    scopeType === 'BRANCH' && !draft.overrides.optimization
      ? companyDefaults.optimization
      : draft.optimization;
  const displayedCostPenalty =
    scopeType === 'BRANCH' && !draft.overrides.costPenalty
      ? companyDefaults.costPenalty
      : draft.costPenalty;

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <Card
        title={
          <Space wrap>
            <span>1. Quy tắc xếp chồng hàng hóa</span>
            {renderScopeBadge(scopeType, draft.overrides.stacking)}
          </Space>
        }
        extra={
          scopeType === 'BRANCH' ? (
            <Space>
              <Text type="secondary">Ghi đè riêng</Text>
              <Switch
                aria-label="Ghi đè cấu hình xếp chồng tại chi nhánh"
                checked={draft.overrides.stacking}
                disabled={!canManage || loading}
                onChange={(checked) => onToggleOverride?.('stacking', checked)}
              />
            </Space>
          ) : null
        }
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="Ràng buộc vật lý & lối dỡ hàng 3D luôn được bảo vệ tự động"
          description={`Khi bật xếp chồng, optimizer vẫn bắt buộc kiểm tra cùng chuẩn hàng tiêu chuẩn, cho phép đặt tầng trên, tổng khối lượng đè lên mỗi kiện không vượt quá ${displayedStacking.maxTopLoadPercent ?? 30}% khối lượng kiện đỡ (và trần tải của kiện), khớp diện tích đáy và không chắn lối dỡ các kiện khác.`}
        />
        <Row gutter={[16, 16]}>
          <Col xs={24} md={12}>
            <Space direction="vertical" size={4} style={{ width: '100%' }}>
              <Text strong>Cho phép xếp chồng hàng hóa</Text>
              <Space>
                <Switch
                  aria-label="Bật xếp chồng hàng hóa"
                  checked={displayedStacking.enabled}
                  disabled={!isStackingEditable}
                  onChange={(checked) =>
                    onChangeDraft((prev) => ({
                      ...prev,
                      stacking: { ...prev.stacking, enabled: checked },
                    }))
                  }
                />
                <Text type="secondary">
                  {displayedStacking.enabled
                    ? 'Đang bật xếp nhiều tầng trong điều phối thực & tối ưu'
                    : 'Đang tắt (chỉ xếp 1 lớp trên sàn xe)'}
                </Text>
              </Space>
            </Space>
          </Col>

          <Col xs={24} md={12}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Quy tắc chủ hàng khi xếp chồng
            </Text>
            <Select<StackingOwnerMode>
              aria-label="Quy tắc chủ hàng khi xếp chồng"
              value={displayedStacking.ownerMode}
              disabled={!isStackingEditable || !displayedStacking.enabled}
              style={{ width: '100%' }}
              onChange={(value) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  stacking: { ...prev.stacking, ownerMode: value },
                }))
              }
              options={[
                { value: 'SAME_CUSTOMER', label: STACKING_OWNER_MODE_LABELS.SAME_CUSTOMER },
                { value: 'ANY_CUSTOMER', label: STACKING_OWNER_MODE_LABELS.ANY_CUSTOMER },
              ]}
            />
          </Col>

          <Col xs={24} md={12}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Số tầng chồng tối đa (2 - 20 tầng)
            </Text>
            <InputNumber
              aria-label="Số tầng chồng tối đa"
              min={2}
              max={20}
              precision={0}
              style={{ width: '100%' }}
              value={displayedStacking.maxTiers}
              disabled={!isStackingEditable || !displayedStacking.enabled}
              onChange={(value) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  stacking: { ...prev.stacking, maxTiers: value ?? 2 },
                }))
              }
            />
          </Col>

          <Col xs={24} md={12}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Khoảng hở nâng kiện qua cửa (mm)
            </Text>
            <InputNumber
              aria-label="Khoảng hở nâng kiện qua cửa"
              min={1}
              max={5000}
              precision={0}
              addonAfter="mm"
              style={{ width: '100%' }}
              value={displayedStacking.liftClearanceMm}
              disabled={!isStackingEditable || !displayedStacking.enabled}
              onChange={(value) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  stacking: { ...prev.stacking, liftClearanceMm: value ?? 50 },
                }))
              }
            />
          </Col>

          <Col xs={24} md={12}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Tải trọng đè tối đa lên kiện dưới (%)
            </Text>
            <InputNumber
              aria-label="Tỷ lệ tải đè tối đa lên kiện dưới"
              min={1}
              max={100}
              precision={0}
              addonAfter="%"
              style={{ width: '100%' }}
              value={displayedStacking.maxTopLoadPercent}
              disabled={!isStackingEditable || !displayedStacking.enabled}
              onChange={(value) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  stacking: { ...prev.stacking, maxTopLoadPercent: value ?? 30 },
                }))
              }
            />
          </Col>
        </Row>
      </Card>

      <Card
        title={
          <Space wrap>
            <span>2. Điều phối & Tối ưu tự động</span>
            {renderScopeBadge(scopeType, draft.overrides.optimization)}
          </Space>
        }
        extra={
          scopeType === 'BRANCH' ? (
            <Space>
              <Text type="secondary">Ghi đè riêng</Text>
              <Switch
                aria-label="Ghi đè cấu hình tối ưu tại chi nhánh"
                checked={draft.overrides.optimization}
                disabled={!canManage || loading}
                onChange={(checked) => onToggleOverride?.('optimization', checked)}
              />
            </Space>
          ) : null
        }
      >
        <Row gutter={[16, 16]}>
          <Col xs={24} md={(displayedOptimization.stopMode ?? 'CONVERGENCE') === 'CONVERGENCE' ? 12 : 8}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Cơ chế dừng tối ưu
            </Text>
            <Select<'CONVERGENCE' | 'FIXED_CEILING'>
              aria-label="Cơ chế dừng tối ưu"
              style={{ width: '100%' }}
              value={displayedOptimization.stopMode ?? 'CONVERGENCE'}
              disabled={!isOptimizationEditable}
              options={[
                { value: 'CONVERGENCE', label: 'Hội tụ tự động (Không giới hạn trần)' },
                { value: 'FIXED_CEILING', label: 'Giới hạn trần cố định (Legacy)' },
              ]}
              onChange={(stopMode) =>
                onChangeDraft((prev) => {
                  const legacyMaxSec =
                    prev.optimization.maxTimeSeconds > 0 && prev.optimization.maxTimeSeconds < 3600
                      ? prev.optimization.maxTimeSeconds
                      : 600;
                  return {
                    ...prev,
                    optimization: {
                      ...prev.optimization,
                      stopMode,
                      maxTimeSeconds: stopMode === 'FIXED_CEILING' ? legacyMaxSec : 3600,
                      earlyStopPatience:
                        stopMode === 'FIXED_CEILING'
                          ? 0
                          : prev.optimization.earlyStopPatience && prev.optimization.earlyStopPatience > 0
                            ? prev.optimization.earlyStopPatience
                            : 3,
                      defaultSearchBudgetSeconds:
                        stopMode === 'FIXED_CEILING' ? deriveSearchBudgetSeconds(legacyMaxSec) : 0,
                    },
                  };
                })
              }
            />
            <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
              Hội tụ tự động dừng sớm khi không còn cải thiện đáng kể; người dùng có thể chủ động dừng &amp; lấy phương án tốt nhất bất kỳ lúc nào sau khi có nghiệm hợp lệ.
            </Text>
          </Col>

          {(displayedOptimization.stopMode ?? 'CONVERGENCE') === 'CONVERGENCE' ? (
            <Col xs={24} md={12}>
              <Text strong style={{ display: 'block', marginBottom: 6 }}>
                Ngưỡng kiên nhẫn hội tụ
              </Text>
              <InputNumber
                aria-label="Ngưỡng kiên nhẫn hội tụ"
                min={1}
                max={50}
                precision={0}
                addonAfter="mức"
                style={{ width: '100%' }}
                value={
                  displayedOptimization.earlyStopPatience && displayedOptimization.earlyStopPatience > 0
                    ? displayedOptimization.earlyStopPatience
                    : 3
                }
                disabled={!isOptimizationEditable}
                onChange={(value) =>
                  onChangeDraft((prev) => ({
                    ...prev,
                    optimization: {
                      ...prev.optimization,
                      stopMode: 'CONVERGENCE',
                      earlyStopPatience: value ?? 3,
                      maxTimeSeconds: 3600,
                      defaultSearchBudgetSeconds: 0,
                    },
                  }))
                }
              />
              <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
                Hệ thống chạy 1 lượt liên tục không ngắt chặng; dừng sớm khi không còn cải thiện ≥ 0,1% (mặc định mức 3 ≈ 80 giây đứng yên cho bài toán lớn).
              </Text>
            </Col>
          ) : (
            <Col xs={24} md={8}>
              <Text strong style={{ display: 'block', marginBottom: 6 }}>
                Trần thời gian tối ưu tối đa
              </Text>
              <InputNumber
                aria-label="Trần thời gian tối ưu tối đa"
                min={5}
                max={3600}
                precision={0}
                addonAfter="giây"
                style={{ width: '100%' }}
                value={displayedOptimization.maxTimeSeconds}
                disabled={!isOptimizationEditable}
                onChange={(value) => {
                  const nextMax = value ?? 600;
                  onChangeDraft((prev) => ({
                    ...prev,
                    optimization: {
                      ...prev.optimization,
                      maxTimeSeconds: nextMax,
                      defaultSearchBudgetSeconds: deriveSearchBudgetSeconds(nextMax),
                    },
                  }));
                }}
              />
              <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
                Tự động phân bổ tối đa {deriveSearchBudgetSeconds(displayedOptimization.maxTimeSeconds)} giây (~63%) cho tìm kiếm ban đầu và{' '}
                {Math.max(0, displayedOptimization.maxTimeSeconds - deriveSearchBudgetSeconds(displayedOptimization.maxTimeSeconds))} giây còn lại cho ghép chéo CP-SAT, đánh bóng 3D &amp; kiểm chứng; đợt ít đơn tự dừng nhanh hơn.
              </Text>
            </Col>
          )}

          <Col xs={24} md={8}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Chế độ tối ưu tuyến
            </Text>
            <Select<'ECONOMY' | 'BALANCED'>
              aria-label="Chế độ tối ưu tuyến"
              style={{ width: '100%' }}
              value={displayedOptimization.planningMode ?? 'ECONOMY'}
              disabled={!isOptimizationEditable}
              options={[
                { value: 'ECONOMY', label: 'Tiết kiệm chi phí' },
                { value: 'BALANCED', label: 'Cân bằng giờ lái (+5% trần chi phí)' },
              ]}
              onChange={(planningMode) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  optimization: { ...prev.optimization, planningMode },
                }))
              }
            />
            <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
              Chọn Tiết kiệm để ưu tiên tổng chi phí thấp nhất, hoặc Cân bằng để san đều giờ lái trong trần +5% chi phí.
            </Text>
          </Col>

          <Col xs={24} md={8}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Số seed Hybrid ALNS
            </Text>
            <Select<number>
              aria-label="Số seed Hybrid ALNS"
              showSearch
              optionFilterProp="label"
              style={{ width: '100%' }}
              value={displayedOptimization.hybridSeedCount ?? 0}
              disabled={!isOptimizationEditable}
              options={[
                { value: 0, label: 'Tự động' },
                { value: 1, label: '1 seed' },
                { value: 2, label: '2 seed' },
                { value: 3, label: '3 seed' },
                ...((displayedOptimization.hybridSeedCount ?? 0) > 3
                  ? [
                      {
                        value: displayedOptimization.hybridSeedCount,
                        label: `${displayedOptimization.hybridSeedCount} seed`,
                      },
                    ]
                  : []),
              ]}
              onChange={(hybridSeedCount) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  optimization: { ...prev.optimization, hybridSeedCount },
                }))
              }
            />
            <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
              Tối đa 3 seed chạy cùng lúc trong ngân sách tìm kiếm. Kết quả giữ tối đa 3 phương án khác nhau.
            </Text>
          </Col>

          <Col xs={24} md={8}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Thời gian chuẩn bị trước khi xuất phát
            </Text>
            <InputNumber
              aria-label="Thời gian chuẩn bị trước khi xuất phát"
              min={0}
              max={240}
              precision={0}
              addonAfter="phút"
              style={{ width: '100%' }}
              value={displayedOptimization.dispatchPreparationMinutes ?? 20}
              disabled={!isOptimizationEditable}
              onChange={(value) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  optimization: {
                    ...prev.optimization,
                    dispatchPreparationMinutes: value ?? 20,
                  },
                }))
              }
            />
            <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
              Cộng thêm thời gian xe và tài xế chuẩn bị nếu chọn giờ bắt đầu sát thời điểm hiện tại.
            </Text>
          </Col>

          <Col xs={24}>
            <Checkbox checked={displayedOptimization.enforceWeightBalance ?? false}
              disabled={!isOptimizationEditable} onChange={(event) => onChangeDraft(prev => ({
                ...prev, optimization: { ...prev.optimization, enforceWeightBalance: event.target.checked },
              }))}
            >Chặn phương án vượt ngưỡng lệch tải</Checkbox>
            <Space wrap style={{ marginTop: 6 }}>
              {([
                ['maxLateralImbalancePercent', 'Lệch ngang tối đa'],
                ['maxLongitudinalImbalancePercent', 'Lệch dọc tối đa'],
              ] as const).map(([field, label]) => (
                <InputNumber key={field} aria-label={label} placeholder={label} addonAfter="%"
                  min={0.01} max={100} precision={2} value={displayedOptimization[field] ?? null}
                  disabled={!isOptimizationEditable || !displayedOptimization.enforceWeightBalance}
                  onChange={(value) => onChangeDraft(prev => ({
                    ...prev, optimization: { ...prev.optimization, [field]: value },
                  }))}
                />
              ))}
            </Space>
          </Col>
        </Row>
      </Card>

      <Card
        title={
          <Space wrap>
            <span>3. Chi phí, hạn giao hàng và phạt trễ</span>
            {renderScopeBadge(scopeType, draft.overrides.costPenalty)}
          </Space>
        }
        extra={
          scopeType === 'BRANCH' ? (
            <Space>
              <Text type="secondary">Ghi đè riêng</Text>
              <Switch
                aria-label="Ghi đè cấu hình chi phí và phạt trễ tại chi nhánh"
                checked={draft.overrides.costPenalty}
                disabled={!canManage || loading}
                onChange={(checked) => onToggleOverride?.('costPenalty', checked)}
              />
            </Space>
          ) : null
        }
      >
        <Row gutter={[16, 16]}>
          <Col xs={24} md={6}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Giá nhiên liệu (VNĐ / lít)
            </Text>
            <InputNumber
              aria-label="Giá nhiên liệu"
              min={1}
              max={10_000_000}
              addonAfter="VNĐ"
              style={{ width: '100%' }}
              formatter={(value) => `${value}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
              parser={(value) => Number((value || '').replace(/,/g, ''))}
              value={displayedCostPenalty.fuelPricePerLiter}
              disabled={!isCostEditable}
              onChange={(value) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  costPenalty: { ...prev.costPenalty, fuelPricePerLiter: value ?? 23_500 },
                }))
              }
            />
          </Col>

          <Col xs={24} md={6}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Số phút làm việc / tháng
            </Text>
            <InputNumber
              aria-label="Số phút làm việc mỗi tháng"
              min={60}
              max={44_640}
              precision={0}
              addonAfter="phút"
              style={{ width: '100%' }}
              value={displayedCostPenalty.monthlyWorkingMinutes}
              disabled={!isCostEditable}
              onChange={(value) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  costPenalty: { ...prev.costPenalty, monthlyWorkingMinutes: value ?? 10_560 },
                }))
              }
            />
          </Col>

          <Col xs={24} md={6}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Giờ bắt đầu ca (HH:mm)
            </Text>
            <Input
              aria-label="Giờ bắt đầu ca"
              placeholder="08:00"
              maxLength={5}
              value={displayedCostPenalty.workStartTime}
              disabled={!isCostEditable}
              onChange={(event) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  costPenalty: { ...prev.costPenalty, workStartTime: event.target.value },
                }))
              }
            />
          </Col>

          <Col xs={24} md={6}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Giờ kết thúc ca (HH:mm)
            </Text>
            <Input
              aria-label="Giờ kết thúc ca"
              placeholder="17:00"
              maxLength={5}
              value={displayedCostPenalty.workEndTime}
              disabled={!isCostEditable}
              onChange={(event) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  costPenalty: { ...prev.costPenalty, workEndTime: event.target.value },
                }))
              }
            />
          </Col>

          <Col span={24}>
            <Divider style={{ margin: 0 }} />
          </Col>
          <Col span={24}>
            <Text strong>Hạn giao hàng và phạt trễ</Text>
            <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
              Hạn giao được tính từ thời điểm đặt đơn. Phí lưu hàng trên xe được tính tự động trong thuật toán theo quãng đường đi vòng vượt tuyến thẳng.
            </Text>
          </Col>

          <Col xs={24} md={12}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Hạn giao sau khi đặt đơn
            </Text>
            <InputNumber
              aria-label="Số ngày ân hạn giao hàng"
              min={0}
              max={365}
              precision={0}
              addonAfter="ngày"
              style={{ width: '100%' }}
              value={displayedCostPenalty.deliveryGraceDays}
              disabled={!isCostEditable}
              onChange={(value) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  costPenalty: { ...prev.costPenalty, deliveryGraceDays: value ?? 0 },
                }))
              }
            />
          </Col>

          <Col xs={24} md={12}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              Mức phạt mỗi ngày trễ
            </Text>
            <InputNumber
              aria-label="Mức phạt mỗi ngày trễ"
              min={0}
              max={1_000_000_000}
              precision={0}
              addonAfter="VNĐ / ngày"
              style={{ width: '100%' }}
              formatter={(value) => `${value}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
              parser={(value) => Number((value || '').replace(/,/g, ''))}
              value={displayedCostPenalty.lateDeliveryPenaltyValue}
              disabled={!isCostEditable}
              onChange={(value) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  costPenalty: { ...prev.costPenalty, lateDeliveryPenaltyValue: value ?? 0 },
                }))
              }
            />
          </Col>

          <Col span={24}>
            <Text type="secondary">
              {displayedCostPenalty.lateDeliveryPenaltyValue > 0
                ? 'Tiền phạt giao trễ = mức phạt mỗi ngày (VNĐ) × số ngày trễ sau hạn giao.'
                : 'Đang để 0 VNĐ / ngày (không tính tiền phạt; thuật toán vẫn dùng hạn giao để ưu tiên đơn sắp quá hạn).'}
            </Text>
          </Col>
        </Row>
        <Divider style={{ margin: '12px 0' }} />
        <Text type="secondary" style={{ fontSize: 12 }}>
          Thay đổi nhóm Chi phí & Phạt trễ sẽ tự động đồng bộ với thông tin cấu hình của các chi nhánh tương ứng.
        </Text>
      </Card>
    </Space>
  );
};
