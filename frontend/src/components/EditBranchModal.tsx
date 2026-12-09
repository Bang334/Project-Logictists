import React, { useEffect, useRef, useState } from 'react';
import {
  Modal,
  Form,
  Input,
  InputNumber,
  Button,
  Space,
  Tag,
  App as AntdApp,
  Alert,
} from 'antd';
import {
  ApartmentOutlined,
  CompassOutlined,
  SaveOutlined,
} from '@ant-design/icons';
import { apiErrorMessage, branchesApi } from '../api/client';
import { Branch } from '../types';
import { MapLocationPickerModal } from './MapLocationPickerModal';

type BranchForm = Pick<Branch, 'name' | 'code' | 'address' | 'phone'> & { latitude?: number | null; longitude?: number | null };

interface EditBranchModalProps {
  open: boolean;
  branch: Branch | null;
  onCancel: () => void;
  onSuccess: () => void;
}

export const EditBranchModal: React.FC<EditBranchModalProps> = ({
  open,
  branch,
  onCancel,
  onSuccess,
}) => {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<BranchForm>();
  const [loading, setLoading] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState<string>();

  const latitude = Form.useWatch('latitude', form);
  const longitude = Form.useWatch('longitude', form);

  const [isMapPickerOpen, setIsMapPickerOpen] = useState(false);

  useEffect(() => {
    if (open && branch) {
      setError(undefined);
      form.setFieldsValue({
        name: branch.name,
        code: branch.code,
        phone: branch.phone || '',
        address: branch.address,
        latitude: branch.latitude,
        longitude: branch.longitude,
      });
    }
  }, [open, branch, form]);

  const handleSelectFromMap = (result: {
    address: string;
    latitude: number;
    longitude: number;
  }) => {
    form.setFieldsValue({ address: result.address, latitude: result.latitude, longitude: result.longitude });
    setIsMapPickerOpen(false);
  };

  const handleSubmit = async (values: BranchForm) => {
    if (!branch || saving.current) return;
    if (!branch.updatedAt) { message.error('Thiếu phiên bản chi nhánh. Hãy tải lại dữ liệu.'); return; }

    try {
      saving.current = true; setLoading(true); setError(undefined);

      const payload = {
        expectedUpdatedAt: branch.updatedAt,
        name: values.name,
        ...(values.address.trim() !== branch.address.trim() ? { address: values.address.trim() } : {}),
        phone: values.phone,
        ...(values.latitude != null && values.longitude != null ? { latitude: values.latitude, longitude: values.longitude } : {}),
      };

      await branchesApi.update(branch.id, payload);
      message.success(`Đã cập nhật địa chỉ và thông tin chi nhánh "${values.name}" thành công!`);
      onSuccess();
      onCancel();
    } catch (error: unknown) {
      setError(apiErrorMessage(error));
    } finally {
      saving.current = false; setLoading(false);
    }
  };

  if (!branch) return null;

  return (
    <>
      <Modal
        title={
          <Space>
            <ApartmentOutlined style={{ color: '#1d4ed8', fontSize: 18 }} />
            <span>Chỉnh Sửa Thông Tin & Địa Chỉ Chi Nhánh</span>
            <Tag color="geekblue">{branch.code}</Tag>
          </Space>
        }
        open={open}
        onCancel={() => { if (!saving.current) onCancel(); }}
        closable={!loading}
        maskClosable={!loading}
        footer={null}
        width={680}
      >
        <Alert
          type="info"
          showIcon
          message="Chỉnh sửa thông tin và địa chỉ chi nhánh. Thay đổi này không sửa địa điểm đã lưu trên đơn hoặc chuyến cũ."
          style={{ marginTop: 12, marginBottom: 16 }}
        />

        {error && <Alert type="error" showIcon message={error} />}
        <Form form={form} layout="vertical" onFinish={handleSubmit} disabled={loading} onValuesChange={changed => {
          if ('address' in changed) form.setFieldsValue({ latitude: null, longitude: null });
        }}>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12 }}>
            <Form.Item
              label="Tên Chi Nhánh"
              name="name"
              rules={[{ required: true, message: 'Nhập tên chi nhánh' }]}
            >
              <Input placeholder="Ví dụ: Kho Vận Miền Bắc - Chi nhánh Hà Nội" />
            </Form.Item>

            <Form.Item label="Mã Chi Nhánh" name="code">
              <Input disabled style={{ backgroundColor: '#f1f5f9', fontWeight: 600 }} />
            </Form.Item>
          </div>

          <Form.Item label="Số Điện Thoại Liên Hệ" name="phone">
            <Input placeholder="Số điện thoại hotline chi nhánh" />
          </Form.Item>

          <Form.Item
            label="Địa Chỉ Chi Nhánh"
            required
            style={{ marginBottom: 8 }}
          >
            <Space.Compact style={{ width: '100%' }}>
              <Form.Item
                name="address"
                noStyle
                rules={[{ required: true, whitespace: true, message: 'Nhập hoặc chọn địa chỉ chi nhánh' }]}
              >
                <Input aria-label="Địa chỉ chi nhánh" placeholder="Nhập địa chỉ chi nhánh" style={{ width: "calc(100% - 160px)" }} />
              </Form.Item>
              <Button
                type="primary"
                ghost
                icon={<CompassOutlined />}
                onClick={() => setIsMapPickerOpen(true)}
                style={{ width: '160px' }}
              >
                Chọn trên bản đồ
              </Button>
            </Space.Compact>
          </Form.Item>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            {([{ name: 'latitude', label: 'Vĩ độ thực tế', limit: 90, other: 'longitude' },
              { name: 'longitude', label: 'Kinh độ thực tế', limit: 180, other: 'latitude' }] as const).map(field => (
              <Form.Item key={field.name} name={field.name} label={field.label}
                rules={[({ getFieldValue }) => ({
                  required: getFieldValue('address')?.trim() !== branch.address.trim() || getFieldValue(field.other) != null,
                  type: 'number', min: -field.limit, max: field.limit,
                  message: `Nhập ${field.label.toLowerCase()} từ ${-field.limit} đến ${field.limit}.`,
                })]}>
                <InputNumber min={-field.limit} max={field.limit} step={0.0001} style={{ width: '100%' }} />
              </Form.Item>
            ))}
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={onCancel}>Hủy bỏ</Button>
            <Button
              type="primary"
              htmlType="submit"
              icon={<SaveOutlined />}
              loading={loading}
            >
              Lưu Thay Đổi Chi Nhánh
            </Button>
          </div>
        </Form>
      </Modal>

      <MapLocationPickerModal
        open={isMapPickerOpen}
        title={`Chọn Vị Trí Chi Nhánh: ${branch.name}`}
        initialLocation={{
          address: form.getFieldValue('address') || branch.address,
          latitude: latitude ?? undefined,
          longitude: longitude ?? undefined,
        }}
        onCancel={() => setIsMapPickerOpen(false)}
        onSelectLocation={handleSelectFromMap}
      />
    </>
  );
};
