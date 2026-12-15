import { Component, type ReactNode } from 'react';
import { Button, Result } from 'antd';

export default class PageErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return <Result status="error" title="Không tải được trang"
        subTitle="Bạn có thể thử tải lại hoặc chuyển sang mục khác trong menu."
        extra={<Button type="primary" onClick={() => window.location.reload()}>Tải lại trang</Button>} />;
    }
    return this.props.children;
  }
}
