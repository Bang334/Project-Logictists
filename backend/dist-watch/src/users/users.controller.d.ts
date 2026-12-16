import { AuthRequest } from '../auth/access';
import { CreateUserDto, ListUsersDto } from './users.dto';
import { UsersService } from './users.service';
export declare class UsersController {
    private readonly users;
    constructor(users: UsersService);
    list(query: ListUsersDto): Promise<{
        items: {
            id: string;
            username: string;
            fullName: string;
            active: boolean;
            createdAt: Date;
            roleScopes: {
                role: {
                    name: string;
                    code: string;
                };
                branch: {
                    id: string;
                    name: string;
                    code: string;
                } | null;
                scopeType: import(".prisma/client").$Enums.ScopeType;
            }[];
        }[];
        total: number;
        page: number;
        pageSize: number;
    }>;
    create(dto: CreateUserDto): Promise<{
        id: string;
        username: string;
        fullName: string;
        active: boolean;
        createdAt: Date;
        roleScopes: {
            role: {
                name: string;
                code: string;
            };
            branch: {
                id: string;
                name: string;
                code: string;
            } | null;
            scopeType: import(".prisma/client").$Enums.ScopeType;
        }[];
    }>;
    lock(id: string, req: AuthRequest): Promise<{
        id: string;
        username: string;
        fullName: string;
        active: boolean;
        createdAt: Date;
        roleScopes: {
            role: {
                name: string;
                code: string;
            };
            branch: {
                id: string;
                name: string;
                code: string;
            } | null;
            scopeType: import(".prisma/client").$Enums.ScopeType;
        }[];
    }>;
}
