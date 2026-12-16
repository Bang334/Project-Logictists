"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.validationException = validationException;
const common_1 = require("@nestjs/common");
function validationException(errors) {
    const fieldErrors = [];
    const walk = (nodes, prefix = '') => {
        for (const node of nodes) {
            const field = prefix ? `${prefix}.${node.property}` : node.property;
            for (const message of Object.values(node.constraints ?? {}))
                fieldErrors.push({ field, message });
            walk(node.children ?? [], field);
        }
    };
    walk(errors);
    return new common_1.BadRequestException({ code: 'VALIDATION_ERROR', message: 'Dữ liệu nhập chưa hợp lệ', fieldErrors });
}
//# sourceMappingURL=validation-errors.js.map