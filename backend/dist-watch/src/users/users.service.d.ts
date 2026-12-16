import { PrismaService } from '../prisma/prisma.service';
import { EventsGateway } from '../events/events.gateway';
import { CreateUserDto, ListUsersDto } from './users.dto';
export declare class UsersService {
    private readonly prisma;
    private readonly events;
    constructor(prisma: PrismaService, events: EventsGateway);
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
    lock(id: string, actorId: string): Promise<{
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
