/**
 * Admin Controller - Hierarchy Management APIs
 * Complete CRUD operations for managing the fashion hierarchy
 */

import { Request, Response } from 'express';
import { z } from 'zod';
import { prismaClient as prisma, withPrismaRetry } from '../utils/prisma';
import { Prisma } from '../generated/prisma';
import bcrypt from 'bcryptjs';
import { syncVendorMaster, getVendorMasterStatus, getLastVendorSyncResult, isVendorSyncInProgress } from '../services/vendorMasterSyncService';
import { syncFlatToSnowflake, getSnowflakeSyncStatus, isSnowflakeSyncInProgress, isSnowflakeSyncConfigured } from '../services/snowflakeFlatSyncService';
import { invalidateMandatoryGridCache, invalidateMajCatVisibleCache } from '../services/zmmArtCreationService';
import { invalidateFieldVisibilityCache } from '../utils/categoryFieldVisibility';
import { invalidateAuthUserCache, typesInclude } from '../middleware/auth';
import path from 'path';
import fs from 'fs';

// ═══════════════════════════════════════════════════════
// VALIDATION SCHEMAS
// ═══════════════════════════════════════════════════════

const DepartmentSchema = z.object({
  code: z.string().min(1).max(50),
  name: z.string().min(1).max(200),
  description: z.string().optional(),
  displayOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

const SubDepartmentSchema = z.object({
  departmentId: z.number().int(),
  code: z.string().min(1).max(50),
  name: z.string().min(1).max(200),
  description: z.string().optional(),
  displayOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

const CategorySchema = z.object({
  subDepartmentId: z.number().int(),
  code: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  description: z.string().optional(),
  displayOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

const MasterAttributeSchema = z.object({
  key: z.string().min(1).max(100),
  label: z.string().min(1).max(200),
  type: z.enum(['TEXT', 'SELECT', 'NUMBER']),
  description: z.string().optional(),
  displayOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
  group: z.string().max(50).optional().nullable(),
});

const AdminCreateUserSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(6).max(128),
  name: z.string().min(1).max(100),
  role: z.enum(['ADMIN', 'USER', 'CREATOR', 'PO_COMMITTEE', 'APPROVER', 'CATEGORY_HEAD', 'SUB_DIVISION_HEAD', 'PD_DESIGNER', 'PLANNING', 'GM_APPROVER', 'GM_CREATOR']).optional().default('USER'),
  division: z.union([z.string(), z.array(z.string())]).optional().nullable(),
  subDivision: z.union([z.string(), z.array(z.string())]).optional().nullable(),
  // Coarse business-unit tag — independent of division/subDivision above,
  // see the doc comment on User.businessDivision in schema.prisma.
  businessDivision: z.enum(['MENS', 'KIDS', 'LADIES', 'PD', 'FABRIC', 'MDM']).optional().nullable(),
  // FG / Fabric / GM — a user can work on more than one. *_NO_APPROVE = edits, but cannot approve.
  articleTypes: z.array(z.enum(['FG', 'FG_NO_APPROVE', 'FABRIC', 'FABRIC_NO_APPROVE', 'GM', 'GM_NO_APPROVE'])).optional()
    .refine((t) => !['FG', 'FABRIC', 'GM'].some((a) => t?.includes(a as any) && t.includes(`${a}_NO_APPROVE` as any)),
      "Article access is either full or can't approve, not both"),
});

const AdminUpdateUserSchema = AdminCreateUserSchema.partial().extend({
  password: z.string().min(6).max(128).optional(),
  // `.partial()` only widens types to `| undefined` — it does NOT strip a
  // `.default()` already baked into a field, so without this override an
  // update that simply omits `role` (any PATCH-style caller that only sends
  // the fields it's actually changing) would resolve to the base schema's
  // `.default('USER')` instead of undefined, and `updateUser` below would
  // then silently overwrite that user's real role with 'USER'. Redeclared
  // here with no default so an omitted role truly stays undefined, and
  // `updateUser`'s `validated.role ?? existingUser.role` correctly keeps
  // whatever role the user already had.
  role: z.enum(['ADMIN', 'USER', 'CREATOR', 'PO_COMMITTEE', 'APPROVER', 'CATEGORY_HEAD', 'SUB_DIVISION_HEAD', 'PD_DESIGNER', 'PLANNING', 'GM_APPROVER', 'GM_CREATOR']).optional(),
});

const normalizeSubDivisionInput = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;

  const tokens = Array.isArray(value)
    ? value.map((item) => String(item || '').trim())
    : String(value)
        .split(/[;,|]+/)
        .map((item) => String(item || '').trim());

  const unique = Array.from(new Set(tokens.filter(Boolean)));
  if (unique.length === 0) return null;
  return unique.join(',');
};

const normalizeDivisionInput = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;

  const tokens = Array.isArray(value)
    ? value.map((item) => String(item || '').trim())
    : String(value)
        .split(/[;,|]+/)
        .map((item) => String(item || '').trim());

  const unique = Array.from(new Set(tokens.filter(Boolean)));
  if (unique.length === 0) return null;
  return unique.join(',');
};

// ═══════════════════════════════════════════════════════
// DEPARTMENTS API
// ═══════════════════════════════════════════════════════

export const getAllDepartments = async (req: Request, res: Response): Promise<void> => {
  try {
    const { includeSubDepts } = req.query;

    const departments = await prisma.department.findMany({
      orderBy: { displayOrder: 'asc' },
      include: includeSubDepts === 'true' ? {
        subDepartments: {
          orderBy: { displayOrder: 'asc' },
        },
      } : undefined,
    });

    res.json({ success: true, data: departments });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const getDepartmentById = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const department = await prisma.department.findUnique({
      where: { id: parseInt(id) },
      include: {
        subDepartments: {
          orderBy: { displayOrder: 'asc' },
          include: {
            categories: {
              orderBy: { displayOrder: 'asc' },
            },
          },
        },
      },
    });

    if (!department) {
      res.status(404).json({ success: false, error: 'Department not found' });
      return;
    }

    res.json({ success: true, data: department });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const createDepartment = async (req: Request, res: Response): Promise<void> => {
  try {
    const validated = DepartmentSchema.parse(req.body);

    const department = await prisma.department.create({
      data: validated,
    });

    res.status(201).json({ success: true, data: department });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ success: false, error: error.issues });
      return;
    }
    res.status(500).json({ success: false, error: error.message });
  }
};

export const updateDepartment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const validated = DepartmentSchema.partial().parse(req.body);

    const department = await prisma.department.update({
      where: { id: parseInt(id) },
      data: validated,
    });

    res.json({ success: true, data: department });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ success: false, error: error.issues });
      return;
    }
    res.status(500).json({ success: false, error: error.message });
  }
};

export const deleteDepartment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    await prisma.department.delete({
      where: { id: parseInt(id) },
    });

    res.json({ success: true, message: 'Department deleted successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// SUB-DEPARTMENTS API
// ═══════════════════════════════════════════════════════

export const getAllSubDepartments = async (req: Request, res: Response): Promise<void> => {
  try {
    const { departmentId } = req.query;

    const subDepartments = await prisma.subDepartment.findMany({
      where: departmentId ? { departmentId: parseInt(departmentId as string) } : undefined,
      orderBy: { displayOrder: 'asc' },
      include: {
        department: true,
      },
    });

    res.json({ success: true, data: subDepartments });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const getSubDepartmentById = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const subDepartment = await prisma.subDepartment.findUnique({
      where: { id: parseInt(id) },
      include: {
        department: true,
        categories: {
          orderBy: { displayOrder: 'asc' },
        },
      },
    });

    if (!subDepartment) {
      res.status(404).json({ success: false, error: 'Sub-department not found' });
      return;
    }

    res.json({ success: true, data: subDepartment });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const createSubDepartment = async (req: Request, res: Response): Promise<void> => {
  try {
    const validated = SubDepartmentSchema.parse(req.body);

    const subDepartment = await prisma.subDepartment.create({
      data: validated,
      include: {
        department: true,
      },
    });

    res.status(201).json({ success: true, data: subDepartment });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ success: false, error: error.issues });
      return;
    }
    res.status(500).json({ success: false, error: error.message });
  }
};

export const updateSubDepartment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const validated = SubDepartmentSchema.partial().parse(req.body);

    const subDepartment = await prisma.subDepartment.update({
      where: { id: parseInt(id) },
      data: validated,
      include: {
        department: true,
      },
    });

    res.json({ success: true, data: subDepartment });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ success: false, error: error.issues });
      return;
    }
    res.status(500).json({ success: false, error: error.message });
  }
};

export const deleteSubDepartment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const subDeptId = parseInt(id);

    // Collect all category IDs under this sub-department
    const categories = await prisma.category.findMany({
      where: { subDepartmentId: subDeptId },
      select: { id: true },
    });
    const categoryIds = categories.map(c => c.id);

    await prisma.$transaction([
      prisma.extractionJob.deleteMany({ where: { categoryId: { in: categoryIds } } }),
      prisma.categoryAttribute.deleteMany({ where: { categoryId: { in: categoryIds } } }),
      prisma.category.deleteMany({ where: { subDepartmentId: subDeptId } }),
      prisma.subDepartment.delete({ where: { id: subDeptId } }),
    ]);

    res.json({ success: true, message: 'Sub-department deleted successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// CATEGORIES API
// ═══════════════════════════════════════════════════════

export const getAllCategories = async (req: Request, res: Response): Promise<void> => {
  try {
    const { departmentId, subDepartmentId, search, page = '1', limit = '50' } = req.query;

    const pageNum = parseInt(page as string);
    const limitNum = parseInt(limit as string);
    const skip = (pageNum - 1) * limitNum;

    const where: any = {};

    if (subDepartmentId) {
      where.subDepartmentId = parseInt(subDepartmentId as string);
    } else if (departmentId) {
      where.subDepartment = {
        departmentId: parseInt(departmentId as string),
      };
    }

    if (search) {
      where.OR = [
        { name: { contains: search as string, mode: 'insensitive' } },
        { code: { contains: search as string, mode: 'insensitive' } },
      ];
    }

    const [categories, total] = await Promise.all([
      prisma.category.findMany({
        where,
        orderBy: { displayOrder: 'asc' },
        include: {
          subDepartment: {
            include: {
              department: true,
            },
          },
        },
        skip,
        take: limitNum,
      }),
      prisma.category.count({ where }),
    ]);

    res.json({
      success: true,
      data: categories,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const createCategory = async (req: Request, res: Response): Promise<void> => {
  try {
    const validated = CategorySchema.parse(req.body);

    const category = await prisma.category.create({
      data: validated,
      include: {
        subDepartment: {
          include: {
            department: true,
          },
        },
      },
    });

    res.status(201).json({ success: true, data: category });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ success: false, error: error.issues });
      return;
    }
    res.status(500).json({ success: false, error: error.message });
  }
};

export const updateCategory = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const validated = CategorySchema.partial().parse(req.body);

    const category = await prisma.category.update({
      where: { id: parseInt(id) },
      data: validated,
      include: {
        subDepartment: {
          include: {
            department: true,
          },
        },
      },
    });

    res.json({ success: true, data: category });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ success: false, error: error.issues });
      return;
    }
    res.status(500).json({ success: false, error: error.message });
  }
};

export const deleteCategory = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const catId = parseInt(id);

    await prisma.$transaction([
      prisma.extractionJob.deleteMany({ where: { categoryId: catId } }),
      prisma.categoryAttribute.deleteMany({ where: { categoryId: catId } }),
      prisma.category.delete({ where: { id: catId } }),
    ]);

    res.json({ success: true, message: 'Category deleted successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const updateCategoryAttributes = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { attributeIds } = req.body;

    if (!Array.isArray(attributeIds)) {
      res.status(400).json({ success: false, error: 'attributeIds must be an array' });
      return;
    }

    await prisma.categoryAttribute.deleteMany({
      where: { categoryId: parseInt(id) },
    });

    const mappings = attributeIds.map((attrId: number, index: number) => ({
      categoryId: parseInt(id),
      attributeId: attrId,
      displayOrder: index,
      isRequired: false,
      isEnabled: true,
    }));

    await prisma.categoryAttribute.createMany({
      data: mappings,
    });

    res.json({ success: true, message: 'Category attributes updated successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Update single category-attribute mapping
export const updateCategoryAttributeMapping = async (req: Request, res: Response): Promise<void> => {
  try {
    const { categoryId, attributeId } = req.params;
    const { isEnabled, isRequired, displayOrder, defaultValue } = req.body;

    // Use upsert to create if doesn't exist, update if exists
    const mapping = await prisma.categoryAttribute.upsert({
      where: {
        categoryId_attributeId: {
          categoryId: parseInt(categoryId),
          attributeId: parseInt(attributeId),
        },
      },
      update: {
        ...(isEnabled !== undefined && { isEnabled }),
        ...(isRequired !== undefined && { isRequired }),
        ...(displayOrder !== undefined && { displayOrder }),
        ...(defaultValue !== undefined && { defaultValue }),
        updatedAt: new Date(),
      },
      create: {
        categoryId: parseInt(categoryId),
        attributeId: parseInt(attributeId),
        isEnabled: isEnabled ?? false,
        isRequired: isRequired ?? false,
        displayOrder: displayOrder ?? 0,
        defaultValue: defaultValue ?? null,
      },
    });

    res.json({ success: true, data: mapping, message: 'Mapping updated successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Remove attribute from category
export const removeAttributeFromCategory = async (req: Request, res: Response): Promise<void> => {
  try {
    const { categoryId, attributeId } = req.params;

    await prisma.categoryAttribute.deleteMany({
      where: {
        categoryId: parseInt(categoryId),
        attributeId: parseInt(attributeId),
      },
    });

    res.json({ success: true, message: 'Attribute removed from category' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// MASTER ATTRIBUTES API
// ═══════════════════════════════════════════════════════

export const getAllMasterAttributes = async (req: Request, res: Response): Promise<void> => {
  try {
    const attributes = await prisma.masterAttribute.findMany({
      orderBy: { displayOrder: 'asc' },
    });

    res.json({ success: true, data: attributes });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const createMasterAttribute = async (req: Request, res: Response): Promise<void> => {
  try {
    const validated = MasterAttributeSchema.parse(req.body);

    const attribute = await prisma.masterAttribute.create({
      data: validated,
    });

    res.status(201).json({ success: true, data: attribute });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ success: false, error: error.issues });
      return;
    }
    res.status(500).json({ success: false, error: error.message });
  }
};

export const updateMasterAttribute = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const validated = MasterAttributeSchema.partial().parse(req.body);

    const attribute = await prisma.masterAttribute.update({
      where: { id: parseInt(id) },
      data: validated,
    });

    res.json({ success: true, data: attribute });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ success: false, error: error.issues });
      return;
    }
    res.status(500).json({ success: false, error: error.message });
  }
};

export const deleteMasterAttribute = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    await prisma.masterAttribute.delete({
      where: { id: parseInt(id) },
    });

    res.json({ success: true, message: 'Attribute deleted successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// HIERARCHY API
// ═══════════════════════════════════════════════════════

let hierarchyTreeCache: { data: unknown; expiry: number } | null = null;
const HIERARCHY_TREE_TTL_MS = 10 * 60 * 1000; // 10 minutes

// Lightweight tree cache (no attributes — for Attribute Mapping left panel)
let hierarchyLightweightCache: { data: unknown; expiry: number } | null = null;

export const getHierarchyTreeLightweight = async (_req: Request, res: Response): Promise<void> => {
  try {
    if (hierarchyLightweightCache && Date.now() < hierarchyLightweightCache.expiry) {
      res.json(hierarchyLightweightCache.data);
      return;
    }

    // Fetch departments + subDepartments + categories (NO attributes)
    const departments = await prisma.department.findMany({
      orderBy: { displayOrder: 'asc' },
      select: {
        id: true,
        name: true,
        code: true,
        displayOrder: true,
        subDepartments: {
          orderBy: { displayOrder: 'asc' },
          select: {
            id: true,
            name: true,
            code: true,
            displayOrder: true,
            categories: {
              orderBy: { displayOrder: 'asc' },
              select: {
                id: true,
                name: true,
                code: true,
                garmentType: true,
                displayOrder: true,
              },
            },
          },
        },
      },
    });

    // Compute per-category attribute counts via two lightweight groupBy queries
    const [totalCounts, enabledCounts] = await Promise.all([
      prisma.categoryAttribute.groupBy({
        by: ['categoryId'],
        _count: { categoryId: true },
      }),
      prisma.categoryAttribute.groupBy({
        by: ['categoryId'],
        where: { isEnabled: true },
        _count: { categoryId: true },
      }),
    ]);

    const totalMap = new Map(totalCounts.map(r => [r.categoryId, r._count.categoryId]));
    const enabledMap = new Map(enabledCounts.map(r => [r.categoryId, r._count.categoryId]));

    // Merge counts into the category objects
    const departmentsWithCounts = departments.map(dept => ({
      ...dept,
      subDepartments: dept.subDepartments.map(sub => ({
        ...sub,
        categories: sub.categories.map(cat => ({
          ...cat,
          totalCount: totalMap.get(cat.id) ?? 0,
          enabledCount: enabledMap.get(cat.id) ?? 0,
        })),
      })),
    }));

    const responseData = {
      success: true,
      data: { departments: departmentsWithCounts },
    };

    hierarchyLightweightCache = { data: responseData, expiry: Date.now() + HIERARCHY_TREE_TTL_MS };
    res.json(responseData);
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const getHierarchyTree = async (req: Request, res: Response): Promise<void> => {
  try {
    if (hierarchyTreeCache && Date.now() < hierarchyTreeCache.expiry) {
      res.json(hierarchyTreeCache.data);
      return;
    }

    const departments = await prisma.department.findMany({
      orderBy: { displayOrder: 'asc' },
      include: {
        subDepartments: {
          orderBy: { displayOrder: 'asc' },
          include: {
            categories: {
              orderBy: { displayOrder: 'asc' },
              include: {
                attributes: {
                  orderBy: { displayOrder: 'asc' },
                  include: {
                    attribute: {
                      select: {
                        id: true,
                        key: true,
                        label: true,
                        group: true,
                        displayOrder: true,
                        isActive: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    // Count totals
    const totalCategories = departments.reduce((acc, dept) =>
      acc + dept.subDepartments.reduce((subAcc, subDept) =>
        subAcc + subDept.categories.length, 0), 0);

    const totalAttributes = await prisma.masterAttribute.count();

    const responseData = {
      success: true,
      data: {
        departments,
        totalCategories,
        totalAttributes
      }
    };

    hierarchyTreeCache = { data: responseData, expiry: Date.now() + HIERARCHY_TREE_TTL_MS };

    res.json(responseData);
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const clearAllHierarchyCaches = (): void => {
  hierarchyTreeCache = null;
  hierarchyLightweightCache = null;
};

export const invalidateHierarchyCache = async (_req: Request, res: Response): Promise<void> => {
  clearAllHierarchyCaches();
  res.json({ success: true, message: 'Hierarchy tree cache cleared' });
};

// ═══════════════════════════════════════════════════════
// EXTRACTION HISTORY (ADMIN ONLY)
// ═══════════════════════════════════════════════════════

export const getAllExtractions = async (req: Request, res: Response): Promise<void> => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const skip = (page - 1) * limit;

    const [jobs, total] = await Promise.all([
      prisma.extractionJob.findMany({
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip,
        include: {
          category: {
            select: {
              code: true,
              name: true,
              subDepartment: {
                select: {
                  name: true,
                  department: {
                    select: {
                      name: true
                    }
                  }
                }
              }
            }
          },
          user: { select: { id: true, name: true, email: true, role: true } },
        }
      }),
      prisma.extractionJob.count()
    ]);

    res.json({
      success: true,
      data: {
        jobs,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        }
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// USER MANAGEMENT (ADMIN ONLY)
// ═══════════════════════════════════════════════════════

export const getAllUsers = async (req: Request, res: Response): Promise<void> => {
  try {
    const users = await prisma.user.findMany({
      where: { isActive: true },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        division: true,
        subDivision: true,
        businessDivision: true,
        articleTypes: true,
        isActive: true,
        createdAt: true,
        lastLogin: true,
      }
    });

    res.json({ success: true, data: users });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const createUser = async (req: Request, res: Response): Promise<void> => {
  try {
    const validated = AdminCreateUserSchema.parse(req.body);
    const normalizedDivision = normalizeDivisionInput(validated.division);
    const normalizedSubDivision = normalizeSubDivisionInput(validated.subDivision);
    // Division (Mens/Ladies/Kids) only applies to FG; Fabric/GM scope is sub-divisions alone.
    const fgScoped = !validated.articleTypes?.length || typesInclude(validated.articleTypes, 'FG');

    if ((validated.role === 'CREATOR' || validated.role === 'APPROVER' || validated.role === 'SUB_DIVISION_HEAD') && ((fgScoped && !normalizedDivision) || !normalizedSubDivision)) {
      res.status(400).json({ success: false, error: 'Division and Sub-Division are required for this role' });
      return;
    }

    if (validated.role === 'CATEGORY_HEAD' && fgScoped && !normalizedDivision) {
      res.status(400).json({ success: false, error: 'Division is required for Category Head' });
      return;
    }

    const existing = await prisma.user.findUnique({
      where: { email: validated.email.toLowerCase() },
      select: { id: true, isActive: true }
    });

    const hashedPassword = await bcrypt.hash(validated.password, 10);

    if (existing) {
      if (existing.isActive) {
        res.status(409).json({ success: false, error: 'User already exists with this email' });
        return;
      }

      // Reactivate existing inactive user
      const updatedUser = await prisma.user.update({
        where: { id: existing.id },
        data: {
          password: hashedPassword,
          name: validated.name,
          role: validated.role as any,
          division: (validated.role === 'PO_COMMITTEE' || validated.role === 'PLANNING') ? null : normalizedDivision,
          subDivision: (validated.role === 'CATEGORY_HEAD' || validated.role === 'PO_COMMITTEE' || validated.role === 'ADMIN' || validated.role === 'PLANNING') ? null : normalizedSubDivision,
          // PLANNING is company-wide: no division tag (an MDM tag would also give it the final approval).
          businessDivision: validated.role === 'PLANNING' ? null : validated.businessDivision ?? null,
          articleTypes: validated.role === 'PLANNING' ? [] : Array.from(new Set(validated.articleTypes ?? [])),
          isActive: true,
        },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          division: true,
          subDivision: true,
          businessDivision: true,
          articleTypes: true,
          isActive: true,
          createdAt: true,
        }
      });

      res.status(200).json({ success: true, data: updatedUser, message: 'User reactivated successfully' });
      return;
    }

    const user = await prisma.user.create({
      data: {
        email: validated.email.toLowerCase(),
        password: hashedPassword,
        name: validated.name,
        role: validated.role as any,
        division: (validated.role === 'PO_COMMITTEE' || validated.role === 'PLANNING') ? null : normalizedDivision,
        subDivision: (validated.role === 'CATEGORY_HEAD' || validated.role === 'PO_COMMITTEE' || validated.role === 'ADMIN' || validated.role === 'PLANNING') ? null : normalizedSubDivision,
        // PLANNING is company-wide: no division tag (an MDM tag would also give it the final approval).
        businessDivision: validated.role === 'PLANNING' ? null : validated.businessDivision ?? null,
        articleTypes: validated.role === 'PLANNING' ? [] : Array.from(new Set(validated.articleTypes ?? [])),
        isActive: true,
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        division: true,
        subDivision: true,
        businessDivision: true,
        isActive: true,
        createdAt: true,
      }
    });

    res.status(201).json({ success: true, data: user });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      const errorMessage = error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(', ');
      res.status(400).json({ success: false, error: errorMessage });
      return;
    }
    res.status(500).json({ success: false, error: error.message });
  }
};

export const updateUser = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const validated = AdminUpdateUserSchema.parse(req.body);
    const userId = parseInt(id);

    // Check if user exists
    const existingUser = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!existingUser) {
      res.status(404).json({ success: false, error: 'User not found' });
      return;
    }

    const finalRole = validated.role ?? existingUser.role;
    const finalDivision = validated.division !== undefined
      ? normalizeDivisionInput(validated.division)
      : existingUser.division;
    const finalSubDivision = validated.subDivision !== undefined
      ? normalizeSubDivisionInput(validated.subDivision)
      : existingUser.subDivision;
    // Division (Mens/Ladies/Kids) only applies to FG; Fabric/GM scope is sub-divisions alone.
    const finalArticleTypes = validated.articleTypes ?? existingUser.articleTypes ?? [];
    const fgScoped = finalArticleTypes.length === 0 || typesInclude(finalArticleTypes, 'FG');

    if ((finalRole === 'CREATOR' || finalRole === 'APPROVER' || finalRole === 'SUB_DIVISION_HEAD') && ((fgScoped && !finalDivision) || !finalSubDivision)) {
      res.status(400).json({ success: false, error: 'Division and Sub-Division are required for this role' });
      return;
    }

    if (finalRole === 'CATEGORY_HEAD' && fgScoped && !finalDivision) {
      res.status(400).json({ success: false, error: 'Division is required for Category Head' });
      return;
    }

    const gmRole = finalRole === 'GM_APPROVER' || finalRole === 'GM_CREATOR';
    const planningRole = finalRole === 'PLANNING';
    const updateData: any = {
      name: validated.name,
      role: validated.role as any,
      division: (finalRole === 'PO_COMMITTEE' || gmRole || planningRole) ? null : (validated.division !== undefined ? finalDivision : undefined),
      subDivision: (finalRole === 'CATEGORY_HEAD' || finalRole === 'PO_COMMITTEE' || finalRole === 'ADMIN' || planningRole) ? null : (validated.subDivision !== undefined ? normalizeSubDivisionInput(validated.subDivision) : undefined),
      // Unlike division/subDivision, businessDivision has no role-based
      // clearing rule — every role can be tagged Mens/Kids/Ladies/PO, except
      // PLANNING (company-wide; an MDM tag would also give it the final approval).
      businessDivision: planningRole ? null : validated.businessDivision !== undefined ? validated.businessDivision : undefined,
      articleTypes: planningRole ? [] : validated.articleTypes !== undefined ? Array.from(new Set(validated.articleTypes)) : undefined,
      email: validated.email ? validated.email.toLowerCase() : undefined,
    };

    // Only update password if provided
    if (validated.password) {
      updateData.password = await bcrypt.hash(validated.password, 10);
      // Logs the user out of every device (middleware/auth.ts).
      updateData.passwordChangedAt = new Date();
    }

    // Remove undefined fields
    Object.keys(updateData).forEach(key => updateData[key] === undefined && delete updateData[key]);

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: updateData,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        division: true,
        subDivision: true,
        businessDivision: true,
        isActive: true,
        createdAt: true,
      }
    });

    // Role / scope / article types take effect on the user's next request, not after the auth cache expires.
    invalidateAuthUserCache(userId);
    res.json({ success: true, data: updatedUser, message: 'User updated successfully' });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      const errorMessage = error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(', ');
      res.status(400).json({ success: false, error: errorMessage });
      return;
    }
    res.status(500).json({ success: false, error: error.message });
  }
};

export const deactivateUser = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const targetId = parseInt(id);

    if (req.user?.id === targetId) {
      res.status(400).json({ success: false, error: 'You cannot deactivate your own account' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, role: true }
    });

    if (!user) {
      res.status(404).json({ success: false, error: 'User not found' });
      return;
    }

    if (user.role === 'ADMIN') {
      const adminCount = await prisma.user.count({
        where: { role: 'ADMIN', isActive: true }
      });
      if (adminCount <= 1) {
        res.status(400).json({ success: false, error: 'Cannot deactivate the last active admin' });
        return;
      }
    }

    const updated = await prisma.user.update({
      where: { id: targetId },
      data: { isActive: false }
    });

    res.json({ success: true, data: { id: updated.id, isActive: updated.isActive } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// GM SUB-DIVISIONS (from gm_major_category_details)
// ═══════════════════════════════════════════════════════

export const getGMSubDivisions = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ sub_div: string; div: string }[]>`
      SELECT DISTINCT sub_div, div
      FROM gm_major_category_details
      WHERE sub_div IS NOT NULL AND sub_div <> ''
        AND div IS NOT NULL AND div <> ''
        AND mj_status = 'ACT'
      ORDER BY div, sub_div
    `;
    const subDivisions = rows.map((r) => r.sub_div);
    const divBySubDiv: Record<string, string> = {};
    rows.forEach((r) => { divBySubDiv[r.sub_div] = r.div; });
    res.json({ subDivisions, divBySubDiv });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/** FG sub-divisions (Mens / Ladies / Kids) for the Users page, from major_category_details (2026-12-22). */
export const getFGSubDivisions = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ sub_div: string; div: string }[]>`
      SELECT DISTINCT TRIM(sub_div) AS sub_div, UPPER(TRIM(div)) AS div
      FROM major_category_details
      WHERE TRIM(sub_div) <> '' AND TRIM(div) <> ''
        AND UPPER(TRIM(mc_status)) = 'ACT'
      ORDER BY 2, 1
    `;
    const subDivisions = rows.map((r) => r.sub_div);
    const divBySubDiv: Record<string, string> = {};
    rows.forEach((r) => { divBySubDiv[r.sub_div] = r.div; });
    res.json({ subDivisions, divBySubDiv });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/** Fabric sub-divisions (Denim / Knits / Woven) for the Users page "Fabric Article" access scope. */
export const getFabricSubDivisions = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ sub_div: string; div: string }[]>`
      SELECT DISTINCT sub_div, div
      FROM fabric_article_master
      WHERE sub_div IS NOT NULL AND sub_div <> ''
        AND div IS NOT NULL AND div <> ''
        AND status = 'ACT'
      ORDER BY div, sub_div
    `;
    const subDivisions = rows.map((r) => r.sub_div);
    const divBySubDiv: Record<string, string> = {};
    rows.forEach((r) => { divBySubDiv[r.sub_div] = r.div; });
    res.json({ subDivisions, divBySubDiv });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// EXPENSE AND IMAGE ANALYTICS (ADMIN ONLY)
// ═══════════════════════════════════════════════════════

/**
 * Get total expenses from all extraction jobs
 * Calculates total cost price and total selling price
 */
export const getExpenseAnalytics = async (req: Request, res: Response): Promise<void> => {
  try {
    const { dateFrom, dateTo, status } = req.query;

    const flatWhere: any = {
      ...(dateFrom || dateTo ? {
        createdAt: {
          ...(dateFrom ? { gte: new Date(dateFrom as string) } : {}),
          ...(dateTo ? { lte: new Date(dateTo as string) } : {})
        }
      } : {}),
      ...(status ? { extractionStatus: status as string } : {})
    };

    const [summary, statusGroups, totalJobsWithCosts] = await withPrismaRetry(() => Promise.all([
      prisma.extractionResultFlat.aggregate({
        where: flatWhere,
        _sum: {
          apiCost: true,
          rate: true
        }
      }),
      prisma.extractionResultFlat.groupBy({
        by: ['extractionStatus'],
        where: flatWhere,
        _count: { _all: true },
        _sum: {
          apiCost: true,
          rate: true
        }
      }),
      prisma.extractionResultFlat.count({ where: flatWhere })
    ]));

    const totalCostPrice = summary._sum.apiCost ? parseFloat(summary._sum.apiCost.toString()) : 0;
    const totalSellingPrice = summary._sum.rate ? parseFloat(summary._sum.rate.toString()) : 0;
    const totalProfit = totalSellingPrice - totalCostPrice;
    const profitMargin = totalSellingPrice > 0 ? ((totalProfit / totalSellingPrice) * 100).toFixed(2) : '0.00';

    const statusBreakdown: any = {};
    statusGroups.forEach((group) => {
      const statusKey = group.extractionStatus || 'UNKNOWN';
      statusBreakdown[statusKey] = {
        count: group._count._all,
        totalCostPrice: group._sum.apiCost ? parseFloat(group._sum.apiCost.toString()) : 0,
        totalSellingPrice: group._sum.rate ? parseFloat(group._sum.rate.toString()) : 0,
      };
    });

    res.json({
      success: true,
      data: {
        totalCostPrice: parseFloat(totalCostPrice.toFixed(4)), // higher precision for API costs
        totalSellingPrice: parseFloat(totalSellingPrice.toFixed(2)),
        totalProfit: parseFloat(totalProfit.toFixed(2)),
        profitMargin: parseFloat(profitMargin),
        totalJobsWithCosts,
        jobsWithoutCosts: 0, // Flat table entries should have costs
        statusBreakdown,
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Get total number of images used for attribute extraction.
 * Uses DB-level aggregations — never loads all rows into memory.
 */
export const getImageUsageAnalytics = async (req: Request, res: Response): Promise<void> => {
  try {
    const { dateFrom, dateTo, status, categoryId } = req.query;

    // Build shared where clause
    const where: any = {};
    if (dateFrom || dateTo) {
      where.createdAt = {};
      if (dateFrom) where.createdAt.gte = new Date(dateFrom as string);
      if (dateTo)   where.createdAt.lte = new Date(dateTo as string);
    }
    if (status)     where.status     = status as string;
    if (categoryId) where.categoryId = parseInt(categoryId as string);

    // ── All aggregations run in parallel at the DB level ──────────────────────
    const [
      totalImages,
      uniqueImageUrls,
      byStatus,
      byCategory,
      byDay,
    ] = await Promise.all([
      // Total job count
      prisma.extractionJob.count({ where }),

      // Distinct image URLs (proxy for unique images)
      prisma.extractionJob.findMany({
        where,
        select: { imageUrl: true },
        distinct: ['imageUrl'],
      }),

      // Count grouped by status
      prisma.extractionJob.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
      }),

      // Count grouped by category (join via sub-query)
      prisma.extractionJob.groupBy({
        by: ['categoryId'],
        where,
        _count: { _all: true },
      }),

      // Count grouped by date (last 30 days only, keep payload small)
      prisma.extractionJob.groupBy({
        by: ['createdAt'],
        where: {
          ...where,
          createdAt: {
            ...(where.createdAt ?? {}),
            gte: where.createdAt?.gte ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
          },
        },
        _count: { _all: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    // Resolve category names for the category breakdown
    const categoryIds = byCategory.map(r => r.categoryId).filter(Boolean) as number[];
    const categories = categoryIds.length > 0
      ? await prisma.category.findMany({
          where: { id: { in: categoryIds } },
          select: { id: true, name: true, code: true },
        })
      : [];
    const catMap = new Map(categories.map(c => [c.id, c]));

    // Shape responses
    const statusBreakdown: Record<string, number> = {};
    for (const r of byStatus) statusBreakdown[r.status] = r._count._all;

    const categoryBreakdown: Record<string, number> = {};
    for (const r of byCategory) {
      const cat = catMap.get(r.categoryId!);
      const key = cat ? `${cat.code} (${cat.name})` : String(r.categoryId);
      categoryBreakdown[key] = r._count._all;
    }

    // Collapse groupBy-createdAt into YYYY-MM-DD buckets
    const dailyBreakdown: Record<string, number> = {};
    for (const r of byDay) {
      const day = new Date(r.createdAt).toISOString().slice(0, 10);
      dailyBreakdown[day] = (dailyBreakdown[day] ?? 0) + r._count._all;
    }
    const sortedDaily = Object.keys(dailyBreakdown).sort().reduce(
      (acc: Record<string, number>, k) => { acc[k] = dailyBreakdown[k]; return acc; }, {}
    );
    const dayCount = Object.keys(sortedDaily).length;

    res.json({
      success: true,
      data: {
        totalImages,
        uniqueImages: uniqueImageUrls.length,
        averageImagesPerDay: (totalImages / Math.max(dayCount, 1)).toFixed(2),
        statusBreakdown,
        categoryBreakdown,
        dailyBreakdown: sortedDaily,
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Get detailed expense data per image
 * Returns image URL, tokens, and cost for each extraction
 */
export const getDetailedExpenses = async (req: Request, res: Response): Promise<void> => {
  try {
    const { limit, offset } = req.query;

    const parsedLimit = typeof limit === 'string' ? parseInt(limit, 10) : 500;
    const parsedOffset = typeof offset === 'string' ? parseInt(offset, 10) : 0;
    // Hard cap at 1000 to prevent OOM — 64k+ records in one JSON response crashes the process
    const take = Math.min(Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 500, 1000);

    const whereClause = {
      extractionStatus: 'COMPLETED', // Only show completed extractions
      isGeneric: true,               // Exclude variants — they are DB copies, never extracted by Gemini
      apiCost: { gt: 0 },            // Hide rows with no AI cost (Duplicate copies, manual rows: NULL/0)
    } as const;

    // Fetch detailed expense data from flat table (paginated)
    const expenses = await prisma.extractionResultFlat.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      take,
      ...(parsedOffset > 0 ? { skip: parsedOffset } : {}),
      select: {
        id: true,
        jobId: true,
        articleNumber: true,
        imageUrl: true,
        inputTokens: true,
        outputTokens: true,
        apiCost: true,
        createdAt: true,
        majorCategory: true,
        designNumber: true,
      },
    });

    // Format the data for frontend
    const formattedExpenses = expenses.map((expense) => ({
      // Row id, not job_id: duplicates have job_id NULL (and KIDS copies can share
      // a job), which gave several table rows the same key.
      key: expense.id,
      jobId: expense.jobId,
      imageName: expense.designNumber || 'Unknown', // display label (image_name column dropped)
      articleNumber: expense.articleNumber, // Include article number
      imageUrl: expense.imageUrl,
      inputTokens: expense.inputTokens || 0,
      outputTokens: expense.outputTokens || 0,
      cost: expense.apiCost ? parseFloat(expense.apiCost.toString()) : 0,
      category: expense.majorCategory || 'N/A',
      createdAt: expense.createdAt,
    }));

    const totalCount = await prisma.extractionResultFlat.count({ where: whereClause });

    res.json({
      success: true,
      data: formattedExpenses,
      total: totalCount,
    });
  } catch (error: any) {
    console.error('Error fetching detailed expenses:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// BACKFILL: Fix subDivision for all watcher articles using majorCategory
// POST /api/admin/backfill-watcher-subdivisions
// Logic:
//   - majorCategory present → look up Category.code → SubDepartment.code → use as subDivision
//   - majorCategory absent  → set subDivision = null
// ═══════════════════════════════════════════════════════
export const backfillWatcherSubDivisions = async (req: Request, res: Response) => {
  try {
    // Load all watcher flat rows
    const rows = await prisma.extractionResultFlat.findMany({
      where: { source: 'WATCHER' },
      select: { id: true, majorCategory: true, subDivision: true },
    });

    // Build a cache: majorCategory code → subDepartment code (avoid repeated DB hits)
    const cache = new Map<string, string | null>();

    let updated = 0;
    let cleared = 0;
    let notFound = 0;
    let skipped = 0;

    for (const row of rows) {
      const mc = row.majorCategory?.trim() || null;

      if (!mc) {
        // No major category — clear subDivision
        if (row.subDivision !== null && row.subDivision !== '') {
          await prisma.extractionResultFlat.update({
            where: { id: row.id },
            data: { subDivision: null },
          });
          cleared++;
        } else {
          skipped++;
        }
        continue;
      }

      // Look up correct subDivision from DB category
      let correctSubDivision: string | null;
      if (cache.has(mc)) {
        correctSubDivision = cache.get(mc)!;
      } else {
        const category = await prisma.category.findFirst({
          where: { code: { equals: mc, mode: 'insensitive' } },
          select: { subDepartment: { select: { code: true } } },
        });
        correctSubDivision = category?.subDepartment?.code ?? null;
        cache.set(mc, correctSubDivision);
      }

      if (!correctSubDivision) {
        // Category not found in DB — leave subDivision unchanged
        notFound++;
        continue;
      }

      // Only update if it's currently wrong
      if (row.subDivision !== correctSubDivision) {
        await prisma.extractionResultFlat.update({
          where: { id: row.id },
          data: { subDivision: correctSubDivision },
        });
        updated++;
      } else {
        skipped++;
      }
    }

    res.json({
      success: true,
      message: 'Watcher subDivision backfill complete',
      stats: {
        total: rows.length,
        updated,
        cleared,
        notFound,
        skipped,
      },
    });
  } catch (error: any) {
    console.error('Error in backfillWatcherSubDivisions:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// SRM SYNC (ADMIN)
// ═══════════════════════════════════════════════════════

/**
 * GET /api/admin/srm/status
 * Returns current DB SRM stats + next scheduled sync windows.
 * Does NOT call the external SRM API (fast, DB-only).
 */
export const getSrmSyncStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const [total, byDivision, byStatus, lastRecord, pendingEnrichment, hiddenFromApprovers] = await Promise.all([
      prisma.extractionResultFlat.count({ where: { source: 'SRM' } }),
      prisma.extractionResultFlat.groupBy({
        by: ['division'],
        where: { source: 'SRM' },
        _count: { _all: true },
      }),
      prisma.extractionResultFlat.groupBy({
        by: ['approvalStatus'],
        where: { source: 'SRM' },
        _count: { _all: true },
      }),
      prisma.extractionResultFlat.findFirst({
        where: { source: 'SRM' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
      prisma.extractionResultFlat.count({
        where: { source: 'SRM', extractionStatus: 'SRM_IMPORT', imageUrl: { not: null } },
      }),
      // Records currently hidden from approvers because extraction is still running (<30min old)
      prisma.extractionResultFlat.count({
        where: {
          source: 'SRM',
          extractionStatus: 'SRM_IMPORT',
          createdAt: { gt: new Date(Date.now() - 30 * 60 * 1000) },
        },
      }),
    ]);

    // Next scheduled syncs: 12:00 and 20:00 IST = 06:30 and 14:30 UTC
    const now = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000;
    const istNow = new Date(now.getTime() + istOffset);
    const todayIST = istNow.toISOString().slice(0, 10);
    const nextSyncs = ['12:00', '20:00'].map(t => {
      const [h, m] = t.split(':').map(Number);
      const candidate = new Date(`${todayIST}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`);
      // candidate is in IST-as-UTC; convert to real UTC
      const realUtc = new Date(candidate.getTime() - istOffset);
      if (realUtc <= now) realUtc.setDate(realUtc.getDate() + 1);
      return { istTime: t, utc: realUtc.toISOString() };
    });

    const { getLastSrmSyncResult } = await import('../services/srmSyncService');

    res.json({
      success: true,
      data: {
        totalInDb: total,
        lastSyncAt: lastRecord?.createdAt ?? null,
        pendingEnrichment,
        hiddenFromApprovers,
        divisionBreakdown: byDivision.map(r => ({ division: r.division, count: r._count._all })),
        statusBreakdown: byStatus.map(r => ({ status: r.approvalStatus, count: r._count._all })),
        nextScheduledSyncs: nextSyncs,
        schedule: 'Daily at 12:00 PM and 8:00 PM IST',
        lastSyncResult: getLastSrmSyncResult(),
      },
    });
  } catch (error: any) {
    console.error('Error in getSrmSyncStatus:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/srm/sync
 * Manually triggers a full SRM sync. Idempotent — existing records are skipped.
 * Returns inserted / skipped / errors counts. VLM enrichment runs sequentially in background.
 */
export const triggerSrmSync = async (req: Request, res: Response): Promise<void> => {
  // SRM sync can take 2+ minutes — respond immediately and run in background
  // to avoid the request timeout firing and causing "headers already sent" errors
  res.status(202).json({ success: true, message: 'SRM sync started in background. Check server logs for results.' });

  try {
    const { syncFromSrm } = await import('../services/srmSyncService');
    console.log('[Admin] Manual SRM sync triggered');
    const result = await syncFromSrm();
    console.log(`[Admin] Manual SRM sync complete — inserted:${result.inserted} skipped:${result.skipped} errors:${result.errors}`);
  } catch (error: any) {
    console.error('Error in triggerSrmSync:', error);
  }
};

/**
 * POST /api/admin/srm/enrich
 * Backfills VLM extraction for all SRM records that have an image but are still
 * at SRM_IMPORT status. Runs sequentially (2s gap per record) to avoid rate limits.
 * Returns immediately with a count; enrichment continues in background.
 */
export const triggerSrmEnrichment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { backfillSrmVlmEnrichment } = await import('../services/srmSyncService');

    // Respond IMMEDIATELY — enrichment runs for many minutes and even a count query
    // can hang >100s (Cloudflare timeout) if the DB pool is busy from a prior run.
    res.json({
      success: true,
      message: 'SRM enrichment started in background. Check server logs for progress.',
    });

    // Count + run entirely in background after response is sent
    void (async () => {
      try {
        const { prismaClient: prisma } = await import('../utils/prisma');
        const pending = await prisma.extractionResultFlat.count({
          where: { source: 'SRM', extractionStatus: 'SRM_IMPORT', imageUrl: { not: null } },
        });
        if (pending === 0) {
          console.log('[Admin] SRM enrichment: all records already enriched.');
          return;
        }
        console.log(`[Admin] Manual SRM enrichment triggered — ${pending} records to process`);
        const r = await backfillSrmVlmEnrichment();
        console.log(`[Admin] SRM enrichment complete — enriched:${r.enriched} failed:${r.failed}`);
      } catch (err: any) {
        console.error('[Admin] SRM enrichment background error:', err?.message);
      }
    })();
  } catch (error: any) {
    console.error('Error in triggerSrmEnrichment:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/srm/sync-by-ref
 * Fetch a single SRM presentation by PPT ref_no and insert/enrich its images.
 * Body: { refNo: string, approvedOnly?: boolean }
 */
export const syncSrmByRef = async (req: Request, res: Response): Promise<void> => {
  try {
    const { refNo, approvedOnly } = req.body as { refNo?: string; approvedOnly?: boolean };

    if (!refNo || typeof refNo !== 'string' || !refNo.trim()) {
      res.status(400).json({ success: false, error: 'refNo is required (e.g. PRES-00721)' });
      return;
    }

    const cleanRef = refNo.trim().toUpperCase();

    // ── Duplicate presentation guard ─────────────────────────────────────
    // Block re-sync if this presentation already has records in extraction_results_flat.
    const existingCount = await prisma.extractionResultFlat.count({
      where: { pptNumber: cleanRef },
    });
    if (existingCount > 0) {
      res.status(409).json({
        success: false,
        error: `Presentation ${cleanRef} already has ${existingCount} record(s) in the database. Re-extraction is not allowed to prevent duplicates.`,
        existingCount,
      });
      return;
    }

    const { syncSinglePresentation } = await import('../services/srmSyncService');
    console.log(`[Admin] Single PPT sync triggered for: ${cleanRef}`);

    const result = await syncSinglePresentation(cleanRef, approvedOnly === true);

    res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('Error in syncSrmByRef:', error);
    // Pass through 404 from SRM API as a 404 to the client
    if (error.message?.includes('HTTP 404')) {
      res.status(404).json({ success: false, error: `Presentation not found: ${req.body?.refNo}` });
      return;
    }
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// SRM FAILED EXTRACTIONS (ADMIN)
// ═══════════════════════════════════════════════════════

/**
 * GET /api/admin/srm/failed-extractions
 *
 * Returns paginated SRM records that are still at SRM_IMPORT status
 * (inserted but VLM enrichment never completed).
 *
 * Query params:
 *   page        default 1
 *   limit       default 50, max 200
 *   search      filter by ppt_number or design_number (case-insensitive)
 *   division    filter by division
 */
export const getSrmFailedExtractions = async (req: Request, res: Response): Promise<void> => {
  try {
    const { prismaClient: prisma } = await import('../utils/prisma');

    const page  = Math.max(1, parseInt(req.query.page  as string || '1', 10));
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit as string || '50', 10)));
    const skip  = (page - 1) * limit;

    const search   = (req.query.search   as string || '').trim();
    const division = (req.query.division as string || '').trim();

    const where: any = {
      source:           'SRM',
      extractionStatus: 'SRM_IMPORT',
    };

    if (search) {
      where.OR = [
        { pptNumber:    { contains: search, mode: 'insensitive' } },
        { designNumber: { contains: search, mode: 'insensitive' } },
      ];
    }
    if (division) {
      where.division = { equals: division, mode: 'insensitive' };
    }

    const [total, records] = await Promise.all([
      prisma.extractionResultFlat.count({ where }),
      prisma.extractionResultFlat.findMany({
        where,
        select: {
          id:               true,
          pptNumber:        true,
          designNumber:     true,
          majorCategory:    true,
          division:         true,
          subDivision:      true,
          vendorCode:       true,
          vendorName:       true,
          imageUrl:         true,
          extractionStatus: true,
          approvalStatus:   true,
          sapSyncStatus:    true,
          createdAt:        true,
          updatedAt:        true,
          aiModel:          true,
          avgConfidence:    true,
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
    ]);

    // Summary by division (for the stats cards)
    const divBreakdown = await prisma.extractionResultFlat.groupBy({
      by: ['division'],
      where: { source: 'SRM', extractionStatus: 'SRM_IMPORT' },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
    });

    res.json({
      success: true,
      data: {
        records,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        divisionBreakdown: divBreakdown.map(d => ({
          division: d.division || 'Unknown',
          count:    d._count.id,
        })),
      },
    });
  } catch (error: any) {
    console.error('Error in getSrmFailedExtractions:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/srm/failed-extractions/:id/retry
 *
 * Immediately re-runs VLM enrichment for a single SRM_IMPORT record.
 * Returns the updated extractionStatus synchronously (may take ~30s).
 */
export const retrySrmFailedRecord = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { prismaClient: prisma } = await import('../utils/prisma');

    const record = await prisma.extractionResultFlat.findUnique({
      where:  { id },
      select: { id: true, imageUrl: true, majorCategory: true, extractionStatus: true, pptNumber: true, designNumber: true, approvalStatus: true, sapSyncStatus: true },
    });

    if (!record) {
      res.status(404).json({ success: false, error: 'Record not found' });
      return;
    }

    if (!record.imageUrl) {
      res.status(422).json({ success: false, error: 'Record has no image URL — cannot run VLM' });
      return;
    }

    // Guard: do not overwrite data that has already been approved and synced to SAP.
    // The approver reviewed & edited the fields manually; VLM would clobber their work.
    if (record.approvalStatus === 'APPROVED' && record.sapSyncStatus === 'SYNCED') {
      res.status(409).json({
        success: false,
        error:   'Cannot retry: this article is APPROVED and already SYNCED to SAP. VLM extraction would overwrite manually approved data.',
        approvalStatus: record.approvalStatus,
        sapSyncStatus:  record.sapSyncStatus,
      });
      return;
    }

    // Guard: do not touch legacy records created before 25 May 2026.
    // These are correct SRM imports whose data must not be overwritten by re-extraction.
    const SRM_ENRICHMENT_CUTOFF = new Date('2026-05-25T00:00:00.000Z');
    const fullRecord = await prisma.extractionResultFlat.findUnique({
      where: { id },
      select: { createdAt: true },
    });
    if (fullRecord && fullRecord.createdAt < SRM_ENRICHMENT_CUTOFF) {
      res.status(409).json({
        success: false,
        error:   `Cannot retry: this record was created on ${fullRecord.createdAt.toISOString().slice(0, 10)} (before 2026-05-25). Re-extraction would overwrite the original import data.`,
        createdAt: fullRecord.createdAt,
      });
      return;
    }

    const { enrichSrmRowWithVlmAdmin } = await import('../services/srmSyncService');
    const success = await enrichSrmRowWithVlmAdmin(record.id, record.imageUrl, record.majorCategory);

    const updated = await prisma.extractionResultFlat.findUnique({
      where:  { id },
      select: { extractionStatus: true, articleDescription: true, aiModel: true, avgConfidence: true },
    });

    res.json({
      success,
      id,
      pptNumber:        record.pptNumber,
      designNumber:     record.designNumber,
      extractionStatus: updated?.extractionStatus,
      articleDescription: updated?.articleDescription,
      aiModel:          updated?.aiModel,
      avgConfidence:    updated?.avgConfidence,
      message:          success ? 'VLM enrichment succeeded' : 'VLM enrichment failed — check server logs',
    });
  } catch (error: any) {
    console.error('Error in retrySrmFailedRecord:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/srm/failed-extractions/retry-all
 *
 * Queues VLM re-extraction for ALL current SRM_IMPORT records that have an imageUrl.
 * Responds immediately (202); runs in background.
 *
 * Body (optional): { division?: string } — limit retry to one division
 */
export const retrySrmFailedAll = async (req: Request, res: Response): Promise<void> => {
  try {
    const { prismaClient: prisma } = await import('../utils/prisma');
    const division = (req.body?.division as string || '').trim() || undefined;

    // Only retry records created on or after 2026-05-25.
    // Legacy records (before this date) are correct SRM imports — re-extraction would overwrite their data.
    const SRM_ENRICHMENT_CUTOFF = new Date('2026-05-25T00:00:00.000Z');

    const where: any = {
      source:           'SRM',
      extractionStatus: 'SRM_IMPORT',
      imageUrl:         { not: null },
      createdAt:        { gte: SRM_ENRICHMENT_CUTOFF },
      // Never touch articles that are already APPROVED + SYNCED to SAP
      NOT: { approvalStatus: 'APPROVED', sapSyncStatus: 'SYNCED' },
    };
    if (division) where.division = { equals: division, mode: 'insensitive' };

    const count = await prisma.extractionResultFlat.count({ where });

    if (count === 0) {
      res.json({ success: true, message: 'No failed records found — nothing to retry.', queued: 0 });
      return;
    }

    res.status(202).json({
      success:  true,
      queued:   count,
      message:  `Retry queued for ${count} record(s). Processing in background — check server logs for progress.`,
    });

    // Run entirely in background
    void (async () => {
      try {
        const records = await prisma.extractionResultFlat.findMany({
          where,
          select: { id: true, imageUrl: true, majorCategory: true },
          orderBy: { createdAt: 'asc' },
        });

        const { enrichSrmRowWithVlmAdmin } = await import('../services/srmSyncService');
        const VLM_DELAY = 2000;
        let enriched = 0;
        let failed   = 0;

        for (let i = 0; i < records.length; i++) {
          const rec = records[i];
          if (!rec.imageUrl) continue;
          try {
            const ok = await enrichSrmRowWithVlmAdmin(rec.id, rec.imageUrl, rec.majorCategory);
            if (ok) enriched++; else failed++;
          } catch { failed++; }
          if (i < records.length - 1) await new Promise(r => setTimeout(r, VLM_DELAY));
        }

        console.log(`[Admin] Retry-all complete — enriched:${enriched} failed:${failed} / ${records.length}`);
      } catch (err: any) {
        console.error('[Admin] Retry-all background error:', err?.message);
      }
    })();
  } catch (error: any) {
    console.error('Error in retrySrmFailedAll:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// VENDOR MASTER SYNC (ADMIN)
// ═══════════════════════════════════════════════════════

/**
 * GET /api/admin/vendor-master/status
 * Returns current record count and last sync timestamp.
 */
export const getVendorMasterSyncStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const status = await getVendorMasterStatus();
    res.json({
      success: true,
      data: {
        ...status,
        inProgress: isVendorSyncInProgress(),
        lastResult: getLastVendorSyncResult(),
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/vendor-master/sync
 * Triggers an immediate full sync from v2srm `vendors` (was the DAB API before 2026-12-03).
 * Runs in the background — responds immediately with 202 Accepted.
 */
export const triggerVendorMasterSync = async (req: Request, res: Response): Promise<void> => {
  try {
    if (isVendorSyncInProgress()) {
      res.status(409).json({ success: false, error: 'Sync already in progress' });
      return;
    }

    // Acknowledge immediately — the actual sync can take several minutes
    res.status(202).json({
      success: true,
      message: 'Vendor master sync started in background. Poll /vendor-master/status for progress.',
    });

    syncVendorMaster()
      .then(r =>
        console.log(`[Admin] Vendor master sync complete — upserted:${r.upserted} pages:${r.pages} duration:${r.durationMs}ms`)
      )
      .catch(err =>
        console.error('[Admin] Vendor master sync failed:', err?.message)
      );
  } catch (error: any) {
    console.error('Error in triggerVendorMasterSync:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// SNOWFLAKE FLAT SYNC (ADMIN)
// ═══════════════════════════════════════════════════════

/**
 * GET /api/admin/snowflake-sync/status
 * Last run + last successful run from Snowflake ARTICLE_CREATION_SYNC_LOG.
 */
export const getSnowflakeFlatSyncStatus = async (req: Request, res: Response): Promise<void> => {
  const configured = isSnowflakeSyncConfigured();
  if (!configured) {
    res.json({ success: true, data: { configured, inProgress: false, lastRun: null, lastOk: null } });
    return;
  }
  try {
    const status = await getSnowflakeSyncStatus();
    res.json({ success: true, data: { configured, inProgress: isSnowflakeSyncInProgress(), ...status } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/snowflake-sync/sync
 * Sends changed APPROVED rows to Snowflake now. Runs in the background — 202 Accepted.
 */
export const triggerSnowflakeFlatSync = async (req: Request, res: Response): Promise<void> => {
  if (!isSnowflakeSyncConfigured()) {
    res.status(400).json({ success: false, error: 'Snowflake sync is not configured on this server (SNOWFLAKE_* env vars)' });
    return;
  }
  if (isSnowflakeSyncInProgress()) {
    res.status(409).json({ success: false, error: 'Sync already in progress' });
    return;
  }
  const user = (req as any).user;
  const by = `admin:${user?.email ?? user?.name ?? user?.id ?? 'unknown'}`;
  res.status(202).json({
    success: true,
    message: 'Snowflake sync started in background. Poll /snowflake-sync/status for progress.',
  });
  syncFlatToSnowflake(by)
    .then(r => console.log(`[Admin] Snowflake sync ${r.status} — changed:${r.changedRows} deleted:${r.deletedRows}`))
    .catch(err => console.error('[Admin] Snowflake sync failed:', err?.message));
};

// ═══════════════════════════════════════════════════════
// MAJ-CAT GRID — Excel Upload, Serve & Template
// ═══════════════════════════════════════════════════════

/**
 * GET /api/admin/majcat-grid/template
 * Streams a ready-to-fill Excel template with headers + sample rows.
 */
export const downloadMajCatGridTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Article Creation System';
    wb.created = new Date();

    const ws = wb.addWorksheet('MAJ_CAT_GRID');

    // Row 1 — Title
    ws.mergeCells('A1:J1');
    const title = ws.getCell('A1');
    title.value = '300 MAJOR CATEGORY WISE ACTIVE GRID MASTER';
    title.font = { bold: true, size: 13, color: { argb: 'FF1D3557' } };
    title.alignment = { horizontal: 'center', vertical: 'middle' };
    title.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD6E4F0' } };
    ws.getRow(1).height = 28;

    // Row 2 — blank
    ws.addRow([]);

    // Row 3 — Headers
    const HEADERS = [
      'FG_MAJ_CAT', 'F.GRD SR NO', 'FATHER COMP DIV', 'CHILD GRID SR NO',
      'FATHER COMP MAJ_CAT', 'MVGR GRID SR NO', 'MAIN MVGR',
      'FULL FORM', 'GRID STATUS', 'RECEIVED/AUTO',
    ];
    const REQUIRED_COLS = [0, 4, 6]; // A, E, G — used by the uploader

    const headerRow = ws.addRow(HEADERS);
    headerRow.eachCell((cell, colNum) => {
      const isRequired = REQUIRED_COLS.includes(colNum - 1);
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = {
        type: 'pattern', pattern: 'solid',
        fgColor: { argb: isRequired ? 'FF1D6F42' : 'FF2F5496' },
      };
      cell.border = {
        top: { style: 'thin' }, left: { style: 'thin' },
        bottom: { style: 'thin' }, right: { style: 'thin' },
      };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    });
    ws.getRow(3).height = 32;

    // Row 4 — blank (data starts at row 5 to match original format)
    ws.addRow([]);

    // Sample rows
    const SAMPLES = [
      ['JB_TEES_FS', '1', 'FAB', '1.05', 'WEAVE-01',        '1.05.54',  'B_EYE',     'BIRD EYE',        'ACT', 'AUTO'],
      ['JB_TEES_FS', '1', 'FAB', '1.05', 'WEAVE-01',        '1.05.150', 'CNVS',      'CANVAS',          'ACT', 'AUTO'],
      ['JB_TEES_FS', '1', 'FAB', '1.05', 'M_YARN',          '1.01.10',  'COTTON',    'COTTON',          'ACT', 'AUTO'],
      ['JB_TEES_FS', '1', 'FAB', '1.05', 'M_YARN',          '1.01.20',  'POLYESTER', 'POLYESTER',       'ACT', 'AUTO'],
      ['L_PLAZO',    '2', 'FAB', '2.01', 'M_FAB_DIV',       '2.01.01',  'K',         'KNIT',            'ACT', 'AUTO'],
      ['L_PLAZO',    '2', 'FAB', '2.01', 'M_FAB_DIV',       '2.01.02',  'W',         'WOVEN',           'ACT', 'AUTO'],
      ['L_PLAZO',    '2', 'FAB', '2.01', 'M_FAB_DIV',       '2.01.03',  'DNM',       'DENIM',           'ACT', 'AUTO'],
      ['M_TEES_HS',  '3', 'FAB', '3.01', 'WEAVE-01',        '3.01.01',  'SJ',        'SINGLE JERSEY',   'ACT', 'AUTO'],
      ['M_TEES_HS',  '3', 'FAB', '3.01', 'WEAVE-01',        '3.01.02',  'PIQ',       'PIQUE',           'ACT', 'AUTO'],
      ['M_TEES_HS',  '3', 'FAB', '3.01', 'FAB_MAIN_MVGR-1', '3.02.01',  'SLD',       'SOLID',           'ACT', 'AUTO'],
    ];

    SAMPLES.forEach((row, i) => {
      const r = ws.addRow(row);
      r.eachCell((cell, colNum) => {
        const isRequired = REQUIRED_COLS.includes(colNum - 1);
        cell.border = {
          top: { style: 'thin' }, left: { style: 'thin' },
          bottom: { style: 'thin' }, right: { style: 'thin' },
        };
        cell.fill = {
          type: 'pattern', pattern: 'solid',
          fgColor: { argb: i % 2 === 0 ? 'FFF2F7FF' : 'FFFFFFFF' },
        };
        if (isRequired) cell.font = { bold: true };
      });
    });

    // Column widths
    [18, 12, 16, 16, 22, 16, 14, 22, 14, 16].forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    // Note row
    ws.addRow([]);
    const noteRowNum = ws.rowCount + 1;
    ws.addRow([
      '⚠ NOTE: Data must start from Row 5. ' +
      'Columns A (FG_MAJ_CAT ✱), E (FATHER COMP MAJ_CAT ✱), G (MAIN MVGR ✱) are REQUIRED. ' +
      'Green headers = required by uploader. Blue headers = optional (can be left blank).',
    ]);
    ws.mergeCells(`A${noteRowNum}:J${noteRowNum}`);
    const noteCell = ws.getCell(`A${noteRowNum}`);
    noteCell.font = { italic: true, size: 10, color: { argb: 'FF595959' } };
    noteCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };
    noteCell.alignment = { wrapText: true };
    ws.getRow(noteRowNum).height = 36;

    // Stream to response
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="MAJ_CAT_GRID_TEMPLATE.xlsx"');

    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[MajCatGrid] Template generation error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Meta file only stores upload info (filename, date) — actual values live in Supabase
const MAJ_CAT_META_FILE = path.join(process.cwd(), 'data', 'majCatGridMeta.json');

// ── Async upload job store ─────────────────────────────────────────────────────
type MajCatJobStatus = 'PENDING' | 'PARSING' | 'INSERTING' | 'DONE' | 'FAILED';
interface MajCatJob {
  status: MajCatJobStatus;
  phase: string;
  progress: number; // 0–100
  totalRows: number;
  insertedRows: number;
  error?: string;
  meta?: Record<string, unknown>;
  createdAt: string;
  completedAt?: string;
}
const majCatJobs = new Map<string, MajCatJob>();

// Expire finished jobs after 30 minutes to avoid memory leak
function expireMajCatJob(jobId: string) {
  setTimeout(() => majCatJobs.delete(jobId), 30 * 60 * 1000);
}

/**
 * GET /api/admin/majcat-grid/status
 * Returns metadata about the last uploaded grid + live row counts from Supabase.
 */
export const getMajCatGridStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    // Live counts from DB
    const countResult = await prisma.$queryRaw<{ total: bigint; categories: bigint; attributes: bigint }[]>`
      SELECT
        COUNT(*)                                         AS total,
        COUNT(DISTINCT major_category)                   AS categories,
        COUNT(DISTINCT (major_category || '||' || attribute_name)) AS attributes
      FROM maj_cat_grid_values
    `;
    const { total, categories, attributes } = countResult[0];

    // Upload metadata from file (lightweight)
    let fileMeta: Record<string, any> = {};
    if (fs.existsSync(MAJ_CAT_META_FILE)) {
      try { fileMeta = JSON.parse(fs.readFileSync(MAJ_CAT_META_FILE, 'utf-8')); } catch {}
    }

    if (Number(total) === 0 && !fileMeta.uploadedAt) {
      res.json({ success: true, data: null });
      return;
    }

    res.json({
      success: true,
      data: {
        ...fileMeta,
        totalValues:      Number(total),
        categoriesCount:  Number(categories),
        attributesCount:  Number(attributes),
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/majcat-grid/values
 * Reads all rows from Supabase and returns grouped JSON for frontend caching.
 * Format: { [majorCategory]: { [attributeName]: string[] } }
 */
export const getMajCatGridValues = async (req: Request, res: Response): Promise<void> => {
  try {
    // Optional ?majorCategory=XYZ — return grid values for ONLY that major
    // category (used by the article card so it doesn't pull the entire grid).
    // No param → full grid (used by admin pages, back-compat).
    const majorCategory = ((req.query.majorCategory as string) || '').trim();

    const rows = majorCategory
      ? await prisma.$queryRaw<{ major_category: string; attribute_name: string; value: string }[]>`
          SELECT major_category, attribute_name, value
          FROM maj_cat_grid_values
          WHERE UPPER(TRIM(major_category)) = ${majorCategory.toUpperCase()}
          ORDER BY attribute_name, value
        `
      : await prisma.$queryRaw<{ major_category: string; attribute_name: string; value: string }[]>`
          SELECT major_category, attribute_name, value
          FROM maj_cat_grid_values
          ORDER BY major_category, attribute_name, value
        `;

    // Group into nested object
    const grouped: Record<string, Record<string, string[]>> = {};
    for (const row of rows) {
      if (!grouped[row.major_category]) grouped[row.major_category] = {};
      if (!grouped[row.major_category][row.attribute_name]) grouped[row.major_category][row.attribute_name] = [];
      grouped[row.major_category][row.attribute_name].push(row.value);
    }

    res.json({ success: true, data: grouped });
  } catch (error: any) {
    console.error('[MajCatGrid] Values fetch error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/majcat-grid/upload
 * Accepts a multipart Excel file, responds immediately with 202 + jobId, then
 * parses + truncates + batch-inserts in the background. Poll
 * GET /majcat-grid/upload-status/:jobId for progress.
 */
export const uploadMajCatGrid = async (req: Request, res: Response): Promise<void> => {
  if (!req.file) {
    res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
    return;
  }

  const jobId = `mcg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const originalName = req.file.originalname;
  const fileBuffer = req.file.buffer; // keep buffer in closure; multer memoryStorage

  majCatJobs.set(jobId, {
    status: 'PENDING',
    phase: 'Queued',
    progress: 0,
    totalRows: 0,
    insertedRows: 0,
    createdAt: new Date().toISOString(),
  });

  // Respond immediately — client will poll for status
  res.status(202).json({ success: true, jobId, message: 'Upload started. Poll /majcat-grid/upload-status/:jobId for progress.' });

  // ── Background processing ────────────────────────────────────────────────────
  (async () => {
    const job = majCatJobs.get(jobId)!;
    try {
      // ── Phase 1: Parse Excel ─────────────────────────────────────────────────
      job.status = 'PARSING';
      job.phase  = 'Parsing Excel…';
      job.progress = 5;

      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(fileBuffer as any);

      const ws = wb.worksheets[0];
      if (!ws) throw new Error('No worksheets found in the uploaded Excel file.');

      const COL_MAJ_CAT = 1; // A — FG_MAJ_CAT
      const COL_ATTR    = 5; // E — FATHER COMP MAJ_CAT
      const COL_VALUE   = 7; // G — MAIN MVGR
      const COL_STATUS  = 9; // I — GRID STATUS

      const seen = new Set<string>();
      type GridRow = { major_category: string; attribute_name: string; value: string };
      const flatRows: GridRow[] = [];
      let skipped = 0;
      let inactiveSkipped = 0;

      for (let r = 5; r <= ws.rowCount; r++) {
        const row    = ws.getRow(r);
        const mc     = String(row.getCell(COL_MAJ_CAT).value ?? '').trim();
        const at     = String(row.getCell(COL_ATTR).value    ?? '').trim();
        const v      = String(row.getCell(COL_VALUE).value   ?? '').trim();
        const status = String(row.getCell(COL_STATUS).value  ?? '').trim().toUpperCase();

        if (!mc || !at || !v) { skipped++; continue; }
        if (status && status !== 'ACT') { inactiveSkipped++; continue; }

        const key = `${mc}||${at}||${v}`;
        if (seen.has(key)) continue;
        seen.add(key);
        flatRows.push({ major_category: mc, attribute_name: at, value: v });
      }

      const totalRows       = flatRows.length;
      const categoriesCount = new Set(flatRows.map(r => r.major_category)).size;
      const attributesCount = new Set(flatRows.map(r => `${r.major_category}||${r.attribute_name}`)).size;

      job.phase    = `Parsed ${totalRows.toLocaleString()} rows — inserting into database…`;
      job.progress = 20;
      job.totalRows = totalRows;

      // ── Phase 2: DB replace ──────────────────────────────────────────────────
      job.status = 'INSERTING';
      const BATCH = 5000;
      const totalBatches = Math.ceil(totalRows / BATCH);
      console.log(`[MajCatGrid] Replacing table — ${totalRows} rows in ${totalBatches} batches…`);

      await prisma.$transaction(async (tx) => {
        // The re-upload replaces every row, but the contribution % columns
        // are maintained here, not in this file — park them and put them
        // back onto the same (major_category, attribute_name, value).
        await tx.$executeRaw`
          CREATE TEMP TABLE _mcg_cont_keep ON COMMIT DROP AS
          SELECT major_category, attribute_name, value, bgt_cont_pct, pd_cont_pct, auto_cont_pct
          FROM maj_cat_grid_values
          WHERE bgt_cont_pct IS NOT NULL OR pd_cont_pct IS NOT NULL OR auto_cont_pct IS NOT NULL
        `;
        await tx.$executeRaw`TRUNCATE TABLE maj_cat_grid_values RESTART IDENTITY`;

        for (let i = 0; i < flatRows.length; i += BATCH) {
          const batch = flatRows.slice(i, i + BATCH);
          await tx.$executeRaw`
            INSERT INTO maj_cat_grid_values (major_category, attribute_name, value, uploaded_at)
            SELECT v.major_category, v.attribute_name, v.value, NOW()
            FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
              AS v(major_category text, attribute_name text, value text)
            ON CONFLICT (major_category, attribute_name, value) DO NOTHING
          `;
          const batchDone = Math.floor(i / BATCH) + 1;
          job.insertedRows = Math.min(i + BATCH, flatRows.length);
          // progress: 20–95 during insert phase
          job.progress = 20 + Math.round((batchDone / totalBatches) * 75);
          job.phase    = `Inserting batch ${batchDone}/${totalBatches}…`;
        }

        await tx.$executeRaw`
          UPDATE maj_cat_grid_values g
          SET bgt_cont_pct = k.bgt_cont_pct, pd_cont_pct = k.pd_cont_pct, auto_cont_pct = k.auto_cont_pct
          FROM _mcg_cont_keep k
          WHERE g.major_category = k.major_category AND g.attribute_name = k.attribute_name AND g.value = k.value
        `;
      }, { timeout: 14 * 60 * 1000 });

      // ── Phase 3: Finalize ────────────────────────────────────────────────────
      const meta = {
        uploadedAt:     new Date().toISOString(),
        fileName:       originalName,
        totalRows,
        skippedRows:    skipped,
        inactiveSkipped,
        categoriesCount,
        attributesCount,
      };
      const metaDir = path.join(process.cwd(), 'data');
      if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });
      fs.writeFileSync(MAJ_CAT_META_FILE, JSON.stringify(meta, null, 2), 'utf-8');

      invalidateMajCatVisibleCache();
      invalidateFieldVisibilityCache();

      console.log(`[MajCatGrid] Done — ${totalRows} ACT rows, ${inactiveSkipped} IN-ACT skipped, ${categoriesCount} major categories`);

      job.status      = 'DONE';
      job.phase       = `Complete — ${totalRows.toLocaleString()} rows across ${categoriesCount} major categories`;
      job.progress    = 100;
      job.insertedRows = totalRows;
      job.meta        = meta;
      job.completedAt  = new Date().toISOString();
    } catch (err: any) {
      console.error('[MajCatGrid] Background upload error:', err);
      const job = majCatJobs.get(jobId);
      if (job) {
        job.status      = 'FAILED';
        job.phase       = 'Failed';
        job.error       = err.message || 'Unknown error';
        job.completedAt = new Date().toISOString();
      }
    } finally {
      expireMajCatJob(jobId);
    }
  })();
};

/**
 * GET /api/admin/majcat-grid/upload-status/:jobId
 * Returns current status of a background upload job.
 */
export const getMajCatGridUploadStatus = async (req: Request, res: Response): Promise<void> => {
  const { jobId } = req.params;
  const job = majCatJobs.get(jobId);
  if (!job) {
    res.status(404).json({ success: false, error: 'Job not found or already expired.' });
    return;
  }
  res.json({ success: true, jobId, ...job });
};

// ═══════════════════════════════════════════════════════════════════════════════
// GM MAJOR CATEGORY GRID VALUES (gm_major_category_grid_values)
// ═══════════════════════════════════════════════════════════════════════════════

const GM_GRID_META_FILE = path.join(process.cwd(), 'data', 'gmGridMeta.json');

type GmGridJobStatus = 'PENDING' | 'PARSING' | 'INSERTING' | 'DONE' | 'FAILED';
interface GmGridJob {
  status: GmGridJobStatus;
  phase: string;
  progress: number;
  totalRows: number;
  insertedRows: number;
  error?: string;
  meta?: Record<string, unknown>;
  createdAt: string;
  completedAt?: string;
}
const gmGridJobs = new Map<string, GmGridJob>();
function expireGmGridJob(jobId: string) {
  setTimeout(() => gmGridJobs.delete(jobId), 30 * 60 * 1000);
}

export const getGMGridStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const counts = await prisma.$queryRaw<{ total: bigint; categories: bigint; family_codes: bigint }[]>`
      SELECT
        COUNT(*)                     AS total,
        COUNT(DISTINCT maj_cat_nm)   AS categories,
        COUNT(DISTINCT family_code)  AS family_codes
      FROM gm_major_category_grid_values
    `;
    const { total, categories, family_codes } = counts[0];

    let fileMeta: Record<string, any> = {};
    if (fs.existsSync(GM_GRID_META_FILE)) {
      try { fileMeta = JSON.parse(fs.readFileSync(GM_GRID_META_FILE, 'utf-8')); } catch {}
    }

    if (Number(total) === 0 && !fileMeta.uploadedAt) {
      res.json({ success: true, data: null });
      return;
    }
    res.json({
      success: true,
      data: {
        ...fileMeta,
        totalRows:      Number(total),
        categoriesCount: Number(categories),
        familyCodesCount: Number(family_codes),
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const downloadGMGridTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Article Creation System';
    wb.created = new Date();

    const ws = wb.addWorksheet('GM_GRID');

    const HEADERS = ['div', 'sub_div', 'seg', 'maj_cat_nm', 'family_code', 'mandatory', 'family_name', 'status', 'grid_val', 'uom'];
    const REQUIRED_COLS = [3, 4, 8]; // maj_cat_nm, family_code, grid_val

    ws.mergeCells('A1:J1');
    const title = ws.getCell('A1');
    title.value = 'GM MAJOR CATEGORY GRID VALUES TEMPLATE';
    title.font = { bold: true, size: 13, color: { argb: 'FF1D3557' } };
    title.alignment = { horizontal: 'center', vertical: 'middle' };
    title.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFCE4D6' } };
    ws.getRow(1).height = 28;

    const headerRow = ws.addRow(HEADERS);
    headerRow.eachCell((cell, colNum) => {
      const isRequired = REQUIRED_COLS.includes(colNum - 1);
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isRequired ? 'FF1D6F42' : 'FF2F5496' } };
      cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    });
    ws.getRow(2).height = 28;

    const SAMPLES = [
      ['GM', 'HF', 'GM', 'HF_BED SHEET', 'GM_BRAND', 'MAND', 'Brand', 'ACT', 'V2', null],
      ['GM', 'HF', 'GM', 'HF_BED SHEET', 'GM_BRAND', 'MAND', 'Brand', 'ACT', 'Sub_brand', null],
      ['GM', 'HF', 'GM', 'HF_BED SHEET', 'GM_PRINT_THEME', 'NON MAND', 'Print theme', 'ACT', 'Abstract', null],
      ['GM', 'HF', 'GM', 'HF_BED SHEET', 'GM_YARN', 'NON MAND', 'Yarn', 'ACT', 'Combed_cotton', null],
    ];

    SAMPLES.forEach((row, i) => {
      const r = ws.addRow(row);
      r.eachCell((cell, colNum) => {
        const isRequired = REQUIRED_COLS.includes(colNum - 1);
        cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: i % 2 === 0 ? 'FFFFF9F5' : 'FFFFFFFF' } };
        if (isRequired) cell.font = { bold: true };
      });
    });

    ws.columns = [
      { width: 8 }, { width: 10 }, { width: 8 }, { width: 22 }, { width: 22 },
      { width: 12 }, { width: 20 }, { width: 8 }, { width: 24 }, { width: 8 },
    ];

    const noteRow = ws.rowCount + 2;
    ws.addRow([]);
    ws.addRow(['⚠ NOTE: Required columns (green): maj_cat_nm (D), family_code (E), grid_val (I). mandatory = MAND or NON MAND. status = ACT.']);
    ws.mergeCells(`A${noteRow}:J${noteRow}`);
    const noteCell = ws.getCell(`A${noteRow}`);
    noteCell.font = { italic: true, size: 10, color: { argb: 'FF595959' } };
    noteCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };
    noteCell.alignment = { wrapText: true };
    ws.getRow(noteRow).height = 32;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="GM_GRID_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const downloadGMGridData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const rows: any[] = await prisma.$queryRaw`
      SELECT div, sub_div, seg, maj_cat_nm, family_code, mandatory, family_name, status, grid_val, uom
      FROM gm_major_category_grid_values
      ORDER BY maj_cat_nm, family_code, grid_val
    `;

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('GM_GRID');

    const HEADERS = ['div', 'sub_div', 'seg', 'maj_cat_nm', 'family_code', 'mandatory', 'family_name', 'status', 'grid_val', 'uom'];
    const REQUIRED_COLS = [3, 4, 8];

    ws.mergeCells('A1:J1');
    const titleCell = ws.getCell('A1');
    titleCell.value = 'GM MAJOR CATEGORY GRID VALUES';
    titleCell.font = { bold: true, size: 13, color: { argb: 'FF1D3557' } };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFCE4D6' } };
    ws.getRow(1).height = 28;

    const headerRow = ws.addRow(HEADERS);
    headerRow.eachCell((cell: any, colNum: number) => {
      const isRequired = REQUIRED_COLS.includes(colNum - 1);
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isRequired ? 'FF1D6F42' : 'FF2F5496' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
    });
    ws.getRow(2).height = 28;

    rows.forEach((row, i) => {
      const r = ws.addRow([
        row.div ?? '', row.sub_div ?? '', row.seg ?? '', row.maj_cat_nm ?? '',
        row.family_code ?? '', row.mandatory ?? '', row.family_name ?? '',
        row.status ?? '', row.grid_val ?? '', row.uom ?? '',
      ]);
      r.eachCell((cell: any) => {
        cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: i % 2 === 0 ? 'FFFFF9F5' : 'FFFFFFFF' } };
      });
    });

    ws.columns = [
      { width: 8 }, { width: 10 }, { width: 8 }, { width: 22 }, { width: 22 },
      { width: 12 }, { width: 20 }, { width: 8 }, { width: 24 }, { width: 8 },
    ];

    const filename = `GM_GRID_DATA_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const uploadGMGrid = async (req: Request, res: Response): Promise<void> => {
  if (!req.file) {
    res.status(400).json({ success: false, error: 'No file uploaded.' });
    return;
  }

  const jobId = `gmg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const originalName = req.file.originalname;
  const fileBuffer = req.file.buffer;

  gmGridJobs.set(jobId, {
    status: 'PENDING', phase: 'Queued', progress: 0,
    totalRows: 0, insertedRows: 0, createdAt: new Date().toISOString(),
  });

  res.status(202).json({ success: true, jobId });

  (async () => {
    const job = gmGridJobs.get(jobId)!;
    try {
      job.status = 'PARSING'; job.phase = 'Parsing Excel…'; job.progress = 5;

      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(fileBuffer as any);
      const ws = wb.worksheets[0];
      if (!ws) throw new Error('No worksheets found.');

      // Column indices (1-based): match template headers
      // div(1) sub_div(2) seg(3) maj_cat_nm(4) family_code(5) mandatory(6) family_name(7) status(8) grid_val(9) uom(10)
      const COL_DIV = 1, COL_SUB_DIV = 2, COL_SEG = 3;
      const COL_MAJ_CAT = 4, COL_FAMILY_CODE = 5, COL_MANDATORY = 6;
      const COL_FAMILY_NAME = 7, COL_STATUS = 8, COL_GRID_VAL = 9, COL_UOM = 10;

      type GmRow = {
        div: string | null; sub_div: string | null; seg: string | null;
        maj_cat_nm: string; family_code: string; mandatory: string | null;
        family_name: string | null; status: string; grid_val: string; uom: string | null;
      };
      const flatRows: GmRow[] = [];
      const seen = new Set<string>();
      let skipped = 0;

      // Auto-detect: if row 1 is a title/merged row, data starts at row 2 or 3
      const firstDataRow = 2; // template has headers on row 2, data from row 3

      for (let r = firstDataRow + 1; r <= ws.rowCount; r++) {
        const row = ws.getRow(r);
        const majCat    = String(row.getCell(COL_MAJ_CAT).value    ?? '').trim();
        const famCode   = String(row.getCell(COL_FAMILY_CODE).value ?? '').trim();
        const gridVal   = String(row.getCell(COL_GRID_VAL).value   ?? '').trim();
        const status    = String(row.getCell(COL_STATUS).value      ?? 'ACT').trim().toUpperCase() || 'ACT';

        if (!majCat || !famCode || !gridVal) { skipped++; continue; }

        const key = `${majCat}||${famCode}||${gridVal}`;
        if (seen.has(key)) continue;
        seen.add(key);

        flatRows.push({
          div:         String(row.getCell(COL_DIV).value        ?? '').trim() || null,
          sub_div:     String(row.getCell(COL_SUB_DIV).value    ?? '').trim() || null,
          seg:         String(row.getCell(COL_SEG).value        ?? '').trim() || null,
          maj_cat_nm:  majCat,
          family_code: famCode,
          mandatory:   String(row.getCell(COL_MANDATORY).value  ?? '').trim() || null,
          family_name: String(row.getCell(COL_FAMILY_NAME).value ?? '').trim() || null,
          status,
          grid_val:    gridVal,
          uom:         String(row.getCell(COL_UOM).value        ?? '').trim() || null,
        });
      }

      job.totalRows = flatRows.length;
      job.phase = `Parsed ${flatRows.length.toLocaleString()} rows — inserting…`;
      job.progress = 20;
      job.status = 'INSERTING';

      const BATCH = 2000;
      const totalBatches = Math.ceil(flatRows.length / BATCH);

      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`TRUNCATE TABLE gm_major_category_grid_values RESTART IDENTITY`;
        for (let i = 0; i < flatRows.length; i += BATCH) {
          const batch = flatRows.slice(i, i + BATCH);
          await tx.$executeRaw`
            INSERT INTO gm_major_category_grid_values
              (div, sub_div, seg, maj_cat_nm, family_code, mandatory, family_name, status, grid_val, uom)
            SELECT v.div, v.sub_div, v.seg, v.maj_cat_nm, v.family_code,
                   v.mandatory, v.family_name, v.status, v.grid_val, v.uom
            FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS v(
              div text, sub_div text, seg text, maj_cat_nm text, family_code text,
              mandatory text, family_name text, status text, grid_val text, uom text
            )
          `;
          const batchDone = Math.floor(i / BATCH) + 1;
          job.insertedRows = Math.min(i + BATCH, flatRows.length);
          job.progress = 20 + Math.round((batchDone / totalBatches) * 75);
          job.phase = `Inserting batch ${batchDone}/${totalBatches}…`;
        }
      }, { timeout: 10 * 60 * 1000 });

      const categoriesCount = new Set(flatRows.map(r => r.maj_cat_nm)).size;
      const familyCodesCount = new Set(flatRows.map(r => r.family_code)).size;

      const meta = {
        uploadedAt: new Date().toISOString(),
        fileName: originalName,
        totalRows: flatRows.length,
        skippedRows: skipped,
        categoriesCount,
        familyCodesCount,
      };
      const metaDir = path.join(process.cwd(), 'data');
      if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });
      fs.writeFileSync(GM_GRID_META_FILE, JSON.stringify(meta, null, 2), 'utf-8');

      job.status = 'DONE';
      job.phase = `Complete — ${flatRows.length.toLocaleString()} rows across ${categoriesCount} categories`;
      job.progress = 100;
      job.insertedRows = flatRows.length;
      job.meta = meta;
      job.completedAt = new Date().toISOString();
    } catch (err: any) {
      const j = gmGridJobs.get(jobId);
      if (j) { j.status = 'FAILED'; j.phase = 'Failed'; j.error = err.message; j.completedAt = new Date().toISOString(); }
    } finally {
      expireGmGridJob(jobId);
    }
  })();
};

export const getGMGridUploadStatus = async (req: Request, res: Response): Promise<void> => {
  const { jobId } = req.params;
  const job = gmGridJobs.get(jobId);
  if (!job) { res.status(404).json({ success: false, error: 'Job not found or expired.' }); return; }
  res.json({ success: true, jobId, ...job });
};

// ═══════════════════════════════════════════════════════════════════════════════
// SIZE MASTER (maj_cat_sizes)  — major-category-wise active/inactive sizes
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/admin/size-master/status
 * Returns row/category counts for the maj_cat_sizes table.
 */
export const getSizeMasterStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; categories: bigint; active: bigint }[]>`
      SELECT COUNT(*)::bigint                                               AS total,
             COUNT(DISTINCT major_category)::bigint                         AS categories,
             COUNT(*) FILTER (WHERE UPPER(TRIM(status)) = 'ACT')::bigint    AS active
      FROM maj_cat_sizes
    `;
    const r = rows[0] ?? { total: 0n, categories: 0n, active: 0n };
    res.json({
      success: true,
      data: { total: Number(r.total), categories: Number(r.categories), active: Number(r.active) },
    });
  } catch (error: any) {
    console.error('[SizeMaster] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/size-master/template
 * Returns a blank .xlsx in the exact shape the uploader expects:
 *   sheet "COMPILE", title row 1, headers row 3, data from row 5.
 */
export const downloadSizeMasterTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('COMPILE');

    // Row 1 — title (merged A1:F1)
    ws.mergeCells('A1:F1');
    const titleCell = ws.getCell('A1');
    titleCell.value = 'CENTRAL ACT/IN-ACT SIZE STATUS';
    titleCell.font = { bold: true, size: 13 };
    titleCell.alignment = { horizontal: 'center' };
    ws.getRow(1).height = 22;

    // Row 2 — empty
    ws.addRow([]);

    // Row 3 — headers
    const headers = ['DIV', 'SUB-DIV', 'MC_CD', 'MC_DESC', 'SIZE', 'SIZE ST'];
    const headerRow = ws.addRow(headers);
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    // Row 4 — empty
    ws.addRow([]);

    // Row 5+ — sample data
    ws.addRow(['MENS', 'MW', '115080101', 'M_BLAZER', '38', 'ACT']);
    ws.addRow(['MENS', 'MW', '115080101', 'M_BLAZER', '40', 'ACT']);
    ws.addRow(['MENS', 'MS-IW', '116010201', 'M_BOXER', 'L', 'ACT']);
    ws.addRow(['MENS', 'MS-IW', '116010201', 'M_BOXER', 'XXL', 'IN-ACT']);

    // Column widths
    ws.columns = [
      { width: 12 }, { width: 12 }, { width: 16 }, { width: 22 }, { width: 12 }, { width: 12 },
    ];

    // Note
    ws.addRow([]);
    const noteRow = ws.addRow(['⚠ NOTE: Headers in Row 3, data from Row 5. SIZE ST = ACT or IN-ACT. SIZE may be numeric (38) or text (L, XXL).']);
    ws.mergeCells(`A${noteRow.number}:F${noteRow.number}`);
    noteRow.getCell(1).font = { italic: true, size: 10 };
    noteRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="SIZE_MASTER_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[SizeMaster] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/size-master/download
 * Exports the full maj_cat_sizes table as an .xlsx file in the same format as the upload template.
 */
export const downloadSizeMasterData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const rows: any[] = await prisma.$queryRaw`
      SELECT division, sub_division, mc_code, major_category, size, status
      FROM maj_cat_sizes
      ORDER BY division, sub_division, major_category, size
    `;

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('COMPILE');

    // Row 1 — title (merged A1:F1)
    ws.mergeCells('A1:F1');
    const titleCell = ws.getCell('A1');
    titleCell.value = 'CENTRAL ACT/IN-ACT SIZE STATUS';
    titleCell.font = { bold: true, size: 13 };
    titleCell.alignment = { horizontal: 'center' };
    ws.getRow(1).height = 22;

    // Row 2 — empty
    ws.addRow([]);

    // Row 3 — headers
    const headers = ['DIV', 'SUB-DIV', 'MC_CD', 'MC_DESC', 'SIZE', 'SIZE ST'];
    const headerRow = ws.addRow(headers);
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    // Row 4 — empty
    ws.addRow([]);

    // Row 5+ — data
    for (const row of rows) {
      ws.addRow([
        row.division ?? '',
        row.sub_division ?? '',
        row.mc_code ?? '',
        row.major_category ?? '',
        row.size ?? '',
        row.status ?? '',
      ]);
    }

    ws.columns = [
      { width: 12 }, { width: 12 }, { width: 16 }, { width: 22 }, { width: 12 }, { width: 12 },
    ];

    const filename = `SIZE_MASTER_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[SizeMaster] Download error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

export const downloadMajCatGridData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const rows: any[] = await prisma.$queryRaw`
      SELECT major_category, attribute_name, value
      FROM maj_cat_grid_values
      ORDER BY major_category, attribute_name, value
    `;

    const wb = new ExcelJS.Workbook();
    // Sheet name must match template so upload works from either file
    const ws = wb.addWorksheet('MAJ_CAT_GRID');

    // Uploader reads: A(1)=FG_MAJ_CAT, E(5)=FATHER COMP MAJ_CAT, G(7)=MAIN MVGR, I(9)=GRID STATUS
    // Must match 10-column template layout exactly so this file can be re-uploaded directly.

    // Row 1 — title (merged A1:J1)
    ws.mergeCells('A1:J1');
    const titleCell = ws.getCell('A1');
    titleCell.value = '300 MAJOR CATEGORY WISE ACTIVE GRID MASTER';
    titleCell.font = { bold: true, size: 13, color: { argb: 'FF1D3557' } };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD6E4F0' } };
    ws.getRow(1).height = 28;

    // Row 2 — empty
    ws.addRow([]);

    // Row 3 — headers (10 columns, green for required A/E/G, blue for optional)
    const HEADERS = [
      'FG_MAJ_CAT', 'F.GRD SR NO', 'FATHER COMP DIV', 'CHILD GRID SR NO',
      'FATHER COMP MAJ_CAT', 'MVGR GRID SR NO', 'MAIN MVGR',
      'FULL FORM', 'GRID STATUS', 'RECEIVED/AUTO',
    ];
    const REQUIRED_COLS = [0, 4, 6]; // A, E, G
    const headerRow = ws.addRow(HEADERS);
    headerRow.eachCell((cell: any, colNum: number) => {
      const isRequired = REQUIRED_COLS.includes(colNum - 1);
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isRequired ? 'FF1D6F42' : 'FF2F5496' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = {
        top: { style: 'thin' }, left: { style: 'thin' },
        bottom: { style: 'thin' }, right: { style: 'thin' },
      };
    });
    ws.getRow(3).height = 32;

    // Row 4 — empty
    ws.addRow([]);

    // Row 5+ — data: A=major_category, E=attribute_name, G=value, I=ACT (cols B/C/D/F/H/J left blank)
    for (const row of rows) {
      ws.addRow([
        row.major_category ?? '', // A — FG_MAJ_CAT (col 1)
        '',                        // B — F.GRD SR NO
        '',                        // C — FATHER COMP DIV
        '',                        // D — CHILD GRID SR NO
        row.attribute_name ?? '', // E — FATHER COMP MAJ_CAT (col 5)
        '',                        // F — MVGR GRID SR NO
        row.value ?? '',           // G — MAIN MVGR (col 7)
        '',                        // H — FULL FORM
        'ACT',                     // I — GRID STATUS (col 9)
        '',                        // J — RECEIVED/AUTO
      ]);
    }

    ws.columns = [
      { width: 22 }, { width: 12 }, { width: 16 }, { width: 14 },
      { width: 22 }, { width: 14 }, { width: 22 },
      { width: 22 }, { width: 12 }, { width: 14 },
    ];

    const filename = `MAJ_CAT_GRID_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[MajCatGrid] Download error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/size-master/upload
 * Accepts a multipart Excel (sheet "COMPILE", headers in row 3, data from row 5):
 *   A=DIV  B=SUB-DIV  C=MC_CD  D=MC_DESC  E=SIZE  F=SIZE ST
 * Replaces the maj_cat_sizes table with all rows (ACT and IN-ACT both kept).
 */
export const uploadSizeMaster = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.getWorksheet('COMPILE') ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }

    const C_DIV = 1, C_SUB = 2, C_MC = 3, C_DESC = 4, C_SIZE = 5, C_STATUS = 6;
    const cell = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };

    type SizeRow = { division: string; sub_division: string; mc_code: string; major_category: string; size: string; status: string };
    const rows: SizeRow[] = [];
    const seen = new Set<string>();
    let skipped = 0;

    for (let r = 5; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const division = cell(row, C_DIV);
      const sub      = cell(row, C_SUB);
      const mc       = cell(row, C_MC);
      const desc     = cell(row, C_DESC);
      const size     = cell(row, C_SIZE);
      const status   = cell(row, C_STATUS);

      // Skip fully-blank rows and rows missing the essentials.
      if (!division && !sub && !mc && !desc && !size && !status) { skipped++; continue; }
      if (!mc || !desc || !size) { skipped++; continue; }

      const key = `${division}||${sub}||${mc}||${desc}||${size}||${status}`;
      if (seen.has(key)) continue;
      seen.add(key);

      rows.push({
        division: division,
        sub_division: sub,
        mc_code: mc,
        major_category: desc,
        size: size,
        status: (status || 'ACT').toUpperCase(),
      });
    }

    const total = rows.length;
    const categories = new Set(rows.map(r => r.major_category)).size;
    const active = rows.filter(r => r.status === 'ACT').length;

    const BATCH = 5000;
    console.log(`[SizeMaster] Replacing maj_cat_sizes — ${total} rows in batches of ${BATCH}...`);

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`TRUNCATE TABLE maj_cat_sizes RESTART IDENTITY`;
      for (let i = 0; i < rows.length; i += BATCH) {
        const batch = rows.slice(i, i + BATCH);
        await tx.$executeRaw`
          INSERT INTO maj_cat_sizes (division, sub_division, mc_code, major_category, size, status, created_at)
          SELECT v.division, v.sub_division, v.mc_code, v.major_category, v.size, v.status, NOW()
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
            AS v(division text, sub_division text, mc_code text, major_category text, size text, status text)
        `;
      }
    }, { timeout: 5 * 60 * 1000 });

    console.log(`[SizeMaster] Done — ${total} rows (${active} ACT) across ${categories} major categories; ${skipped} rows skipped.`);

    res.json({
      success: true,
      message: `Size master uploaded. Inserted ${total} rows (${active} ACT) across ${categories} major categories.`,
      data: { uploadedAt: new Date().toISOString(), fileName: req.file.originalname, total, active, categories, skipped },
    });
  } catch (error: any) {
    console.error('[SizeMaster] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════════════════════════════
// COLOR MASTER (color_master)  — father/child colour list for the Add Color dropdown
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/admin/color-master/status
 * Returns row / father-group / distinct-SAP-code counts for color_master.
 */
export const getColorMasterStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; fathers: bigint; codes: bigint }[]>`
      SELECT COUNT(*)::bigint                          AS total,
             COUNT(DISTINCT father_color)::bigint      AS fathers,
             COUNT(DISTINCT sap_create_old)::bigint    AS codes
      FROM color_master
    `;
    const r = rows[0] ?? { total: 0n, fathers: 0n, codes: 0n };
    res.json({
      success: true,
      data: { total: Number(r.total), fathers: Number(r.fathers), codes: Number(r.codes) },
    });
  } catch (error: any) {
    console.error('[ColorMaster] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/color-master/template
 * Returns a blank .xlsx matching the COLOR CHART MASTER layout:
 *   title row 1, headers row 3, data from row 4.
 * Only FATHER COLOR, CHILD COLOR and SAP CREATE OLD are imported; the other
 * columns are included for familiarity and ignored on upload.
 */
export const downloadColorMasterTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('COLOR CHART MASTER');

    // Row 1 — title (merged A1:I1)
    ws.mergeCells('A1:I1');
    const titleCell = ws.getCell('A1');
    titleCell.value = 'NATIONAL COLOR CHART';
    titleCell.font = { bold: true, size: 13 };
    titleCell.alignment = { horizontal: 'center' };
    ws.getRow(1).height = 22;

    // Row 2 — empty
    ws.addRow([]);

    // Row 3 — headers (FATHER COLOR, CHILD COLOR, SAP CREATE OLD are the imported ones)
    const headers = ['S. NO', 'FATHER COLOR', 'FATHER_COLOR__SHORT_FORM', 'CHILD COLOR', 'SAP CREATE OLD', 'SUGGESTED TCX', 'MATCH TYPE', 'HEX CODE', 'CORRECT VISUAL SHADE'];
    const headerRow = ws.addRow(headers);
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    // Row 4+ — sample data
    ws.addRow([1, 'BEIGE', 'BEG', 'CARAMEL BEIGE', 'CRM_BEG', '15-1040 TCX', 'NEAREST', '#E5AA70', 'E5AA70']);
    ws.addRow([2, 'BEIGE', 'BEG', 'ALMOND BEIGE', 'ALM_BEG', '14-1118 TCX', 'NEAREST', '#EDC9AF', 'EDC9AF']);
    ws.addRow([3, 'BLACK', 'BLK', 'JET BLACK', 'JET_BLK', '19-0303 TCX', 'NEAREST', '#000000', '000000']);

    ws.columns = [
      { width: 8 }, { width: 16 }, { width: 22 }, { width: 20 }, { width: 16 },
      { width: 14 }, { width: 12 }, { width: 12 }, { width: 18 },
    ];

    // Note
    ws.addRow([]);
    const noteRow = ws.addRow(['⚠ NOTE: Headers in Row 3, data from Row 4. Only FATHER COLOR, CHILD COLOR and SAP CREATE OLD are imported (matched by header name). SAP CREATE OLD must be unique.']);
    ws.mergeCells(`A${noteRow.number}:I${noteRow.number}`);
    noteRow.getCell(1).font = { italic: true, size: 10 };
    noteRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="COLOR_MASTER_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[ColorMaster] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/color-master/download
 * Exports the full color_master table as an .xlsx in the same format as the upload template.
 */
export const downloadColorMasterData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const rows: any[] = await prisma.$queryRaw`
      SELECT father_color, child_color, sap_create_old
      FROM color_master
      ORDER BY father_color, child_color
    `;

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('COLOR CHART MASTER');

    // Row 1 — title
    ws.mergeCells('A1:I1');
    const titleCell = ws.getCell('A1');
    titleCell.value = 'NATIONAL COLOR CHART';
    titleCell.font = { bold: true, size: 13 };
    titleCell.alignment = { horizontal: 'center' };
    ws.getRow(1).height = 22;

    // Row 2 — empty
    ws.addRow([]);

    // Row 3 — headers
    const headers = ['S. NO', 'FATHER COLOR', 'FATHER_COLOR__SHORT_FORM', 'CHILD COLOR', 'SAP CREATE OLD', 'SUGGESTED TCX', 'MATCH TYPE', 'HEX CODE', 'CORRECT VISUAL SHADE'];
    const headerRow = ws.addRow(headers);
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    // Row 4+ — data (only the 3 stored columns; rest blank)
    rows.forEach((row, i) => {
      ws.addRow([i + 1, row.father_color ?? '', '', row.child_color ?? '', row.sap_create_old ?? '', '', '', '', '']);
    });

    ws.columns = [
      { width: 8 }, { width: 16 }, { width: 22 }, { width: 20 }, { width: 16 },
      { width: 14 }, { width: 12 }, { width: 12 }, { width: 18 },
    ];

    const filename = `COLOR_MASTER_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[ColorMaster] Download error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/color-master/upload
 * Accepts a multipart Excel. Locates the header row (within the first ~15 rows)
 * and maps the FATHER COLOR / CHILD COLOR / SAP CREATE OLD columns by name, so
 * both our template and the original COLOR CHART MASTER file work. Replaces the
 * color_master table. Duplicate SAP codes are skipped (first wins).
 */
export const uploadColorMaster = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.getWorksheet('COLOR CHART MASTER') ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }

    const cellStr = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };
    const norm = (s: string) => s.replace(/[\s_]+/g, ' ').trim().toUpperCase();

    // ── Locate the header row + the three columns we care about ──
    let headerRowNum = -1;
    let cFather = -1, cChild = -1, cSap = -1;
    const maxScan = Math.min(ws.rowCount, 15);
    for (let r = 1; r <= maxScan; r++) {
      const row = ws.getRow(r);
      let father = -1, child = -1, sap = -1;
      for (let c = 1; c <= ws.columnCount; c++) {
        const h = norm(cellStr(row, c));
        if (h === 'FATHER COLOR') father = c;
        else if (h === 'CHILD COLOR') child = c;
        else if (h === 'SAP CREATE OLD') sap = c;
      }
      if (father > 0 && child > 0 && sap > 0) {
        headerRowNum = r; cFather = father; cChild = child; cSap = sap;
        break;
      }
    }

    if (headerRowNum === -1) {
      res.status(400).json({
        success: false,
        error: 'Could not find the header row. The sheet must contain columns named "FATHER COLOR", "CHILD COLOR" and "SAP CREATE OLD".',
      });
      return;
    }

    type ColorRow = { father_color: string; child_color: string; sap_create_old: string };
    const rows: ColorRow[] = [];
    const seen = new Set<string>();
    let skipped = 0;

    for (let r = headerRowNum + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const father = cellStr(row, cFather);
      const child  = cellStr(row, cChild);
      const sap    = cellStr(row, cSap);

      if (!father && !child && !sap) { skipped++; continue; }      // blank row
      if (!child || !sap) { skipped++; continue; }                 // need child + SAP code

      const key = sap.toUpperCase();
      if (seen.has(key)) { skipped++; continue; }                  // duplicate SAP code
      seen.add(key);

      rows.push({ father_color: father, child_color: child, sap_create_old: sap });
    }

    const total = rows.length;
    const fathers = new Set(rows.map(r => r.father_color)).size;

    console.log(`[ColorMaster] Replacing color_master — ${total} rows...`);

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`TRUNCATE TABLE color_master RESTART IDENTITY`;
      const BATCH = 5000;
      for (let i = 0; i < rows.length; i += BATCH) {
        const batch = rows.slice(i, i + BATCH);
        await tx.$executeRaw`
          INSERT INTO color_master (father_color, child_color, sap_create_old)
          SELECT v.father_color, v.child_color, v.sap_create_old
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
            AS v(father_color text, child_color text, sap_create_old text)
        `;
      }
    }, { timeout: 5 * 60 * 1000 });

    console.log(`[ColorMaster] Done — ${total} rows across ${fathers} father colours; ${skipped} rows skipped.`);

    res.json({
      success: true,
      message: `Color master uploaded. Inserted ${total} colours across ${fathers} father colours.`,
      data: { uploadedAt: new Date().toISOString(), fileName: req.file.originalname, total, fathers, skipped },
    });
  } catch (error: any) {
    console.error('[ColorMaster] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════════════════════════════
// GRID VALUES EDITOR (maj_cat_grid_values)
// Browse Group → Attribute → Major Category, then view / add / delete the allowed
// values for that (attribute, major category) pair. Used by the admin "Grid Values" tab.
// ═══════════════════════════════════════════════════════════════════════════════

const GRID_GROUP_ORDER = ['FAB', 'BODY', 'VA ACC.', 'VA PRCS', 'BUSINESS'];
const GRID_GROUP_LABELS: Record<string, string> = {
  FAB: 'Construction & Fabric',
  BODY: 'Body & Construction',
  'VA ACC.': 'Trims & Accessories',
  'VA PRCS': 'Finishing & Process',
  BUSINESS: 'Business & Misc',
};

/**
 * GET /api/admin/grid-values/attributes
 * Returns the 5 New-Articles groups → their attributes (grid key + label),
 * sourced from master_attributes (group + grid_attribute_name).
 */
export const getGridValueAttributes = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ grp: string; grid_key: string; label: string }[]>`
      SELECT "group" AS grp, grid_attribute_name AS grid_key, label
      FROM master_attributes
      WHERE "group" IS NOT NULL AND grid_attribute_name IS NOT NULL
      ORDER BY "group", display_order NULLS LAST, label
    `;
    const byGroup = new Map<string, { gridKey: string; label: string }[]>();
    for (const r of rows) {
      if (!byGroup.has(r.grp)) byGroup.set(r.grp, []);
      // de-dupe by grid key within a group
      if (!byGroup.get(r.grp)!.some((a) => a.gridKey === r.grid_key)) {
        byGroup.get(r.grp)!.push({ gridKey: r.grid_key, label: r.label });
      }
    }
    const data = GRID_GROUP_ORDER
      .filter((g) => byGroup.has(g))
      .map((g) => ({ group: g, label: GRID_GROUP_LABELS[g] ?? g, attributes: byGroup.get(g)! }));
    res.json({ success: true, data });
  } catch (error: any) {
    console.error('[GridValues] attributes error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/grid-values/categories?attribute=M_FAB_DIV
 * Distinct major categories that have grid rows for the attribute (+ value count).
 */
export const getGridValueCategories = async (req: Request, res: Response): Promise<void> => {
  try {
    const attribute = String(req.query.attribute || '').trim();
    if (!attribute) {
      res.status(400).json({ success: false, error: 'attribute query param is required' });
      return;
    }
    // Major categories come from major_category_details (active rows); the count is
    // how many grid values each has for this attribute (0 = none yet).
    const rows = await prisma.$queryRaw<{ major_category: string; n: bigint }[]>`
      SELECT m.maj_cat AS major_category, COUNT(g.id)::bigint AS n
      FROM (
        SELECT DISTINCT TRIM(maj_cat) AS maj_cat
        FROM major_category_details
        WHERE mc_status = 'ACT' AND maj_cat IS NOT NULL AND TRIM(maj_cat) <> ''
      ) m
      LEFT JOIN maj_cat_grid_values g
        ON UPPER(TRIM(g.major_category)) = UPPER(m.maj_cat)
       AND g.attribute_name = ${attribute}
      GROUP BY m.maj_cat
      ORDER BY m.maj_cat
    `;
    res.json({
      success: true,
      data: rows.map((r) => ({ majorCategory: r.major_category, count: Number(r.n) })),
    });
  } catch (error: any) {
    console.error('[GridValues] categories error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/grid-values/values?attribute=M_FAB_DIV&majorCategory=MW_TEES_FS
 * All allowed values for that (attribute, major category) pair.
 */
export const getGridValues = async (req: Request, res: Response): Promise<void> => {
  try {
    const attribute = String(req.query.attribute || '').trim();
    const majorCategory = String(req.query.majorCategory || '').trim();
    if (!attribute || !majorCategory) {
      res.status(400).json({ success: false, error: 'attribute and majorCategory query params are required' });
      return;
    }
    const rows = await prisma.$queryRaw<{ id: bigint; value: string }[]>`
      SELECT id, value
      FROM maj_cat_grid_values
      WHERE attribute_name = ${attribute} AND major_category = ${majorCategory}
      ORDER BY value
    `;
    res.json({
      success: true,
      data: rows.map((r) => ({ id: Number(r.id), value: r.value })),
    });
  } catch (error: any) {
    console.error('[GridValues] values error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** Write one row to the grid_value_audit log. Never throws — auditing must not block the edit. */
async function writeGridValueAudit(
  req: Request,
  action: 'ADD' | 'DELETE',
  attribute: string,
  majorCategory: string,
  value: string,
  remarks: string,
): Promise<void> {
  try {
    const u = (req as any).user;
    await prisma.$executeRaw`
      INSERT INTO grid_value_audit
        (attribute_name, major_category, value, action, remarks, performed_by_id, performed_by_name, performed_by_email, performed_at)
      VALUES
        (${attribute}, ${majorCategory}, ${value}, ${action}, ${remarks},
         ${u?.id ?? null}, ${u?.name ?? null}, ${u?.email ?? null}, NOW())
    `;
  } catch (e: any) {
    console.error('[GridValues] audit write failed:', e?.message);
  }
}

/**
 * POST /api/admin/grid-values/add   body: { attribute, majorCategory, value, remarks }
 * Adds a value (case-insensitive de-dupe). Remarks are required and audited.
 */
export const addGridValue = async (req: Request, res: Response): Promise<void> => {
  try {
    const attribute = String(req.body?.attribute || '').trim();
    const majorCategory = String(req.body?.majorCategory || '').trim();
    const value = String(req.body?.value || '').trim();
    const remarks = String(req.body?.remarks || '').trim();
    if (!attribute || !majorCategory || !value) {
      res.status(400).json({ success: false, error: 'attribute, majorCategory and value are required' });
      return;
    }
    if (!remarks) {
      res.status(400).json({ success: false, error: 'A remark/reason is required to add a value.' });
      return;
    }
    const inserted = await prisma.$executeRaw`
      INSERT INTO maj_cat_grid_values (major_category, attribute_name, value, uploaded_at)
      SELECT ${majorCategory}, ${attribute}, ${value}, NOW()
      WHERE NOT EXISTS (
        SELECT 1 FROM maj_cat_grid_values
        WHERE major_category = ${majorCategory}
          AND attribute_name = ${attribute}
          AND UPPER(TRIM(value)) = UPPER(TRIM(${value}))
      )
    `;
    if (inserted === 0) {
      res.status(409).json({ success: false, error: `"${value}" already exists for ${attribute} / ${majorCategory}.` });
      return;
    }
    await writeGridValueAudit(req, 'ADD', attribute, majorCategory, value, remarks);
    res.json({ success: true, message: `Added "${value}".` });
  } catch (error: any) {
    console.error('[GridValues] add error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/grid-values/delete   body: { id, remarks }
 * Deletes a single grid value by its row id. Remarks are required and audited.
 */
export const deleteGridValue = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = Number(req.body?.id);
    const remarks = String(req.body?.remarks || '').trim();
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ success: false, error: 'A valid numeric id is required' });
      return;
    }
    if (!remarks) {
      res.status(400).json({ success: false, error: 'A remark/reason is required to delete a value.' });
      return;
    }
    // Fetch the row first so the audit log captures what was deleted.
    const rows = await prisma.$queryRaw<{ attribute_name: string; major_category: string; value: string }[]>`
      SELECT attribute_name, major_category, value FROM maj_cat_grid_values WHERE id = ${id}
    `;
    if (rows.length === 0) {
      res.status(404).json({ success: false, error: 'Value not found (already deleted?).' });
      return;
    }
    const { attribute_name, major_category, value } = rows[0];
    await prisma.$executeRaw`DELETE FROM maj_cat_grid_values WHERE id = ${id}`;
    await writeGridValueAudit(req, 'DELETE', attribute_name, major_category, value, remarks);
    res.json({ success: true, message: 'Value deleted.' });
  } catch (error: any) {
    console.error('[GridValues] delete error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/grid-values/audit?attribute=&majorCategory=
 * Audit history (most recent first) for a (attribute, major category) pair.
 */
export const getGridValueAudit = async (req: Request, res: Response): Promise<void> => {
  try {
    const attribute = String(req.query.attribute || '').trim();
    const majorCategory = String(req.query.majorCategory || '').trim();
    if (!attribute || !majorCategory) {
      res.status(400).json({ success: false, error: 'attribute and majorCategory query params are required' });
      return;
    }
    const rows = await prisma.$queryRaw<{
      id: bigint; value: string; action: string; remarks: string | null;
      performed_by_name: string | null; performed_by_email: string | null; performed_at: Date;
    }[]>`
      SELECT id, value, action, remarks, performed_by_name, performed_by_email, performed_at
      FROM grid_value_audit
      WHERE attribute_name = ${attribute} AND major_category = ${majorCategory}
      ORDER BY performed_at DESC
      LIMIT 200
    `;
    res.json({
      success: true,
      data: rows.map((r) => ({
        id: Number(r.id),
        value: r.value,
        action: r.action,
        remarks: r.remarks,
        by: r.performed_by_name || r.performed_by_email || 'Unknown',
        at: r.performed_at,
      })),
    });
  } catch (error: any) {
    console.error('[GridValues] audit error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════════════════════════════
// SIZE MASTER EDITOR (maj_cat_sizes)
// Browse Major Category → its active sizes; add/remove a size with a required
// remark; every change is logged to maj_cat_sizes_audit (who / why / when).
// ═══════════════════════════════════════════════════════════════════════════════

/** Write one row to the maj_cat_sizes_audit log. Never throws. */
async function writeSizeAudit(
  req: Request,
  action: 'ADD' | 'DELETE',
  majorCategory: string,
  size: string,
  remarks: string,
): Promise<void> {
  try {
    const u = (req as any).user;
    await prisma.$executeRaw`
      INSERT INTO maj_cat_sizes_audit
        (major_category, size, action, remarks, performed_by_id, performed_by_name, performed_by_email, performed_at)
      VALUES
        (${majorCategory}, ${size}, ${action}, ${remarks},
         ${u?.id ?? null}, ${u?.name ?? null}, ${u?.email ?? null}, NOW())
    `;
  } catch (e: any) {
    console.error('[SizeMaster] audit write failed:', e?.message);
  }
}

/** GET /api/admin/size-master/categories — major categories with active sizes
 *  (+ count, division, sub-division and the size list for previews / suggestions). */
export const getSizeMasterCategories = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ major_category: string; n: bigint; division: string | null; sub_division: string | null; sizes: string[] | null }[]>`
      SELECT major_category,
             COUNT(*)::bigint AS n,
             MAX(division) AS division,
             MAX(sub_division) AS sub_division,
             ARRAY_AGG(size ORDER BY id) FILTER (WHERE size IS NOT NULL AND TRIM(size) <> '') AS sizes
      FROM maj_cat_sizes
      WHERE UPPER(TRIM(status)) = 'ACT'
      GROUP BY major_category
      ORDER BY major_category
    `;
    res.json({
      success: true,
      data: rows.map((r) => ({
        majorCategory: r.major_category,
        count: Number(r.n),
        division: r.division ?? null,
        subDivision: r.sub_division ?? null,
        sizes: r.sizes ?? [],
      })),
    });
  } catch (error: any) {
    console.error('[SizeMaster] categories error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** GET /api/admin/size-master/sizes?majorCategory=MW_TEES_FS — active sizes for a category. */
export const getSizeMasterSizes = async (req: Request, res: Response): Promise<void> => {
  try {
    const majorCategory = String(req.query.majorCategory || '').trim();
    if (!majorCategory) {
      res.status(400).json({ success: false, error: 'majorCategory query param is required' });
      return;
    }
    const rows = await prisma.$queryRaw<{ id: bigint; size: string }[]>`
      SELECT id, size
      FROM maj_cat_sizes
      WHERE UPPER(TRIM(major_category)) = ${majorCategory.toUpperCase()}
        AND UPPER(TRIM(status)) = 'ACT'
        AND size IS NOT NULL AND TRIM(size) <> ''
      ORDER BY id
    `;
    res.json({ success: true, data: rows.map((r) => ({ id: Number(r.id), size: r.size })) });
  } catch (error: any) {
    console.error('[SizeMaster] sizes error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** POST /api/admin/size-master/add  body: { majorCategory, size, remarks } */
export const addSizeMasterSize = async (req: Request, res: Response): Promise<void> => {
  try {
    const majorCategory = String(req.body?.majorCategory || '').trim();
    const size = String(req.body?.size || '').trim();
    const remarks = String(req.body?.remarks || '').trim();
    if (!majorCategory || !size) {
      res.status(400).json({ success: false, error: 'majorCategory and size are required' });
      return;
    }
    if (!remarks) {
      res.status(400).json({ success: false, error: 'A remark/reason is required to add a size.' });
      return;
    }
    // Copy mc_code / division / sub_division from the category's existing rows so a
    // new size stays grouped with its siblings.
    const inserted = await prisma.$executeRaw`
      INSERT INTO maj_cat_sizes (major_category, size, status, mc_code, division, sub_division, created_at)
      SELECT ${majorCategory}, ${size}, 'ACT',
             (SELECT mc_code FROM maj_cat_sizes WHERE UPPER(TRIM(major_category)) = ${majorCategory.toUpperCase()} AND mc_code IS NOT NULL LIMIT 1),
             (SELECT division FROM maj_cat_sizes WHERE UPPER(TRIM(major_category)) = ${majorCategory.toUpperCase()} AND division IS NOT NULL LIMIT 1),
             (SELECT sub_division FROM maj_cat_sizes WHERE UPPER(TRIM(major_category)) = ${majorCategory.toUpperCase()} AND sub_division IS NOT NULL LIMIT 1),
             NOW()
      WHERE NOT EXISTS (
        SELECT 1 FROM maj_cat_sizes
        WHERE UPPER(TRIM(major_category)) = ${majorCategory.toUpperCase()}
          AND UPPER(TRIM(size)) = UPPER(TRIM(${size}))
          AND UPPER(TRIM(status)) = 'ACT'
      )
    `;
    if (inserted === 0) {
      res.status(409).json({ success: false, error: `Size "${size}" already exists for ${majorCategory}.` });
      return;
    }
    await writeSizeAudit(req, 'ADD', majorCategory, size, remarks);
    res.json({ success: true, message: `Added size "${size}".` });
  } catch (error: any) {
    console.error('[SizeMaster] add error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** POST /api/admin/size-master/delete  body: { id, remarks } */
export const deleteSizeMasterSize = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = Number(req.body?.id);
    const remarks = String(req.body?.remarks || '').trim();
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ success: false, error: 'A valid numeric id is required' });
      return;
    }
    if (!remarks) {
      res.status(400).json({ success: false, error: 'A remark/reason is required to remove a size.' });
      return;
    }
    const rows = await prisma.$queryRaw<{ major_category: string; size: string }[]>`
      SELECT major_category, size FROM maj_cat_sizes WHERE id = ${id}
    `;
    if (rows.length === 0) {
      res.status(404).json({ success: false, error: 'Size not found (already removed?).' });
      return;
    }
    const { major_category, size } = rows[0];
    await prisma.$executeRaw`DELETE FROM maj_cat_sizes WHERE id = ${id}`;
    await writeSizeAudit(req, 'DELETE', major_category, size, remarks);
    res.json({ success: true, message: 'Size removed.' });
  } catch (error: any) {
    console.error('[SizeMaster] delete error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** GET /api/admin/size-master/audit?majorCategory= — change history for a category. */
export const getSizeMasterAudit = async (req: Request, res: Response): Promise<void> => {
  try {
    const majorCategory = String(req.query.majorCategory || '').trim();
    if (!majorCategory) {
      res.status(400).json({ success: false, error: 'majorCategory query param is required' });
      return;
    }
    const rows = await prisma.$queryRaw<{
      id: bigint; size: string; action: string; remarks: string | null;
      performed_by_name: string | null; performed_by_email: string | null; performed_at: Date;
    }[]>`
      SELECT id, size, action, remarks, performed_by_name, performed_by_email, performed_at
      FROM maj_cat_sizes_audit
      WHERE UPPER(TRIM(major_category)) = ${majorCategory.toUpperCase()}
      ORDER BY performed_at DESC
      LIMIT 200
    `;
    res.json({
      success: true,
      data: rows.map((r) => ({
        id: Number(r.id),
        size: r.size,
        action: r.action,
        remarks: r.remarks,
        by: r.performed_by_name || r.performed_by_email || 'Unknown',
        at: r.performed_at,
      })),
    });
  } catch (error: any) {
    console.error('[SizeMaster] audit error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════════════════════════════
// STATUS DASHBOARD (extraction_results_flat)
// Generic-article counts by approval status, grouped Division → Sub-Division.
// ═══════════════════════════════════════════════════════════════════════════════

/** GET /api/admin/status-dashboard — PENDING/APPROVED/REJECTED counts per division & sub-division. */
export const getStatusDashboard = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<
      { division: string | null; sub_division: string | null; approval_status: string | null; n: bigint }[]
    >`
      SELECT division, sub_division, approval_status, COUNT(*)::bigint AS n
      FROM extraction_results_flat
      WHERE is_generic = true
        AND COALESCE(is_old_article, false) = false
      GROUP BY division, sub_division, approval_status
    `;

    const UNSPEC = 'Unspecified';
    type Counts = { pending: number; approved: number; rejected: number; total: number };
    const blank = (): Counts => ({ pending: 0, approved: 0, rejected: 0, total: 0 });
    const bump = (c: Counts, status: string | null, n: number) => {
      const s = (status || '').trim().toUpperCase();
      if (s === 'PENDING') c.pending += n;
      else if (s === 'APPROVED') c.approved += n;
      else if (s === 'REJECTED') c.rejected += n;
      c.total += n;
    };

    const divisions = new Map<string, { counts: Counts; subs: Map<string, Counts> }>();
    const grand = blank();

    for (const r of rows) {
      // Upper-case so case variants (e.g. "Kids" / "KIDS") merge into one group.
      const div = (r.division || '').trim().toUpperCase() || UNSPEC;
      const sub = (r.sub_division || '').trim().toUpperCase() || UNSPEC;
      const n = Number(r.n);
      if (!divisions.has(div)) divisions.set(div, { counts: blank(), subs: new Map() });
      const d = divisions.get(div)!;
      if (!d.subs.has(sub)) d.subs.set(sub, blank());
      bump(d.counts, r.approval_status, n);
      bump(d.subs.get(sub)!, r.approval_status, n);
      bump(grand, r.approval_status, n);
    }

    const data = Array.from(divisions.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([division, d]) => ({
        division,
        ...d.counts,
        subDivisions: Array.from(d.subs.entries())
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([subDivision, c]) => ({ subDivision, ...c })),
      }));

    res.json({ success: true, data, totals: grand });
  } catch (error: any) {
    console.error('[StatusDashboard] error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════════════════════════════
// MANDATORY GRID (maj_cat_mandatory_grid)
// ═══════════════════════════════════════════════════════════════════════════════

const MAJ_CAT_MANDATORY_META_FILE = path.join(process.cwd(), 'data', 'majCatMandatoryMeta.json');

/**
 * GET /api/admin/mandatory-grid/status
 */
export const getMandatoryGridStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const countResult = await prisma.$queryRaw<{ total: bigint; categories: bigint; active: bigint }[]>`
      SELECT
        COUNT(*)                             AS total,
        COUNT(DISTINCT major_category)       AS categories,
        SUM(CASE WHEN is_active THEN 1 ELSE 0 END) AS active
      FROM maj_cat_mandatory_grid
    `;
    const { total, categories, active } = countResult[0];

    let fileMeta: Record<string, any> = {};
    if (fs.existsSync(MAJ_CAT_MANDATORY_META_FILE)) {
      try { fileMeta = JSON.parse(fs.readFileSync(MAJ_CAT_MANDATORY_META_FILE, 'utf-8')); } catch {}
    }

    if (Number(total) === 0 && !fileMeta.uploadedAt) {
      res.json({ success: true, data: null });
      return;
    }

    res.json({
      success: true,
      data: {
        ...fileMeta,                              // includes totalRows (Excel row count), attributesCount
        categoriesCount: Number(categories),      // authoritative from DB (distinct major categories)
        activeMappings:  Number(active),          // active (major_category, sap_key) pairs in DB
        totalMappings:   Number(total),           // total (major_category, sap_key) pairs in DB
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/mandatory-grid/values
 * Returns: { [majorCategory]: { sapKey: boolean } }
 */
export const getMandatoryGridValues = async (req: Request, res: Response): Promise<void> => {
  try {
    // Optional ?majorCategory=XYZ — return mandatory-grid rows for ONLY that
    // major category (used by the article card so it doesn't pull the whole
    // table). No param → full grid (admin pages, back-compat).
    const majorCategory = ((req.query.majorCategory as string) || '').trim();

    const rows = majorCategory
      ? await prisma.$queryRaw<{ major_category: string; sap_key: string; label: string | null; is_active: boolean }[]>`
          SELECT major_category, sap_key, label, is_active
          FROM maj_cat_mandatory_grid
          WHERE UPPER(TRIM(major_category)) = ${majorCategory.toUpperCase()}
          ORDER BY sap_key
        `
      : await prisma.$queryRaw<{ major_category: string; sap_key: string; label: string | null; is_active: boolean }[]>`
          SELECT major_category, sap_key, label, is_active
          FROM maj_cat_mandatory_grid
          ORDER BY major_category, sap_key
        `;

    const grouped: Record<string, Record<string, { isActive: boolean; label: string | null }>> = {};
    for (const row of rows) {
      if (!grouped[row.major_category]) grouped[row.major_category] = {};
      grouped[row.major_category][row.sap_key] = {
        isActive: row.is_active,
        label: row.label ?? null,
      };
    }

    res.json({ success: true, data: grouped });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/mandatory-grid/template
 */
export const downloadMandatoryGridTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('MANDATORY-GRID-TEMPLATE');

    // Title
    ws.mergeCells('A1:F1');
    const titleCell = ws.getCell('A1');
    titleCell.value = 'MAJOR CATEGORY WISE MANDATORY GRID DATA';
    titleCell.font = { bold: true, size: 13 };
    titleCell.alignment = { horizontal: 'center' };
    ws.getRow(1).height = 22;

    // Row 2 empty
    ws.addRow([]);

    // Row 3 — SAP Keys header
    const sapKeys = [
      'DIV', 'SUB-DIV', 'MAJOR_CATEGORY',
      'M_FAB_DIV', 'M_YARN', 'M_YARN-02', 'M_WEAVE_2', 'M_FAB', 'M_FAB2',
      'M_COMPOSITION', 'M_COUNT', 'M_CONSTRUCTION', 'M_LYCRA', 'M_FINISH',
      'M_GSM', 'M_OUNZ', 'M_WIDTH', 'M_COLLAR', 'M_COLLAR_STYLE',
      'M_NECK_BAND_STYLE', 'M_NECK_BAND', 'M_PLACKET', 'M_BLT_MAIN_STYLE',
      'M_SUB_STYLE_BLT', 'M_SLEEVES_MAIN_STYLE', 'M_SLEEVE_FOLD', 'M_BTM_FOLD',
      'M_NO_OF_POCKET', 'M_POCKET', 'M_EXTRA_POCKET', 'M_FIT', 'M_PATTERN',
      'M_LENGTH', 'M_DC_SUB_STYLE', 'M_DC_SHAPE', 'M_BTN_MAIN_MVGR', 'M_BTN_CLR',
      'M_ZIP', 'M_ZIP_COL', 'M_PATCH_TYPE', 'M_PATCHES', 'M_HTRF_STYLE',
      'M_HTRF_TYPE', 'M_PRINT_TYPE', 'M_PRINT_STYLE', 'M_PRINT_PLACEMENT',
      'M_EMBROIDERY', 'M_EMB_TYPE', 'M_EMB_PLACEMENT', 'M_WASH',
      'M_AGE_GROUP', 'PRICE_BAND_CATEGORY', 'FASHION_GRADE', 'PURCH_PRICE', 'MRP',
      'VENDOR-NM', 'G_WEIGHT', 'ARTICLE DIMENSION',
    ];

    const row3 = ws.addRow(sapKeys);
    row3.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    // Row 4 — Labels header
    const labels = [
      'DIV', 'SUB-DIV', 'MAJOR_CATEGORY',
      'M_FAB_DIV', 'M_YARN', 'FAB_MAIN_MVGR-1', 'FAB-MAIN-MVGR-2', 'WEAVE-01', 'WEAVE 02',
      'M_COMPOSITION', 'M_COUNT', 'M_CONSTRUCTION', 'M_LYCRA', 'M_FINISH',
      'M_GSM', 'M_OUNZ', 'M_WIDTH', 'M_COLLAR_TYPE', 'M_COLLAR_STYLE',
      'M_NECK_STYLE', 'M_NECK_TYPE', 'M_PLACKET', 'M_BLT_TYPE',
      'M_BLT_STYLE', 'M_SLEEVES_MAIN_STYLE', 'M_SLEEVE_FOLD', 'M_BTM_FOLD',
      'M_NO_OF_POCKET', 'M_POCKET', 'M_EXTRA_POCKET', 'M_FIT', 'BODY STYLE',
      'M_LENGTH', 'M_DC_STYLE', 'M_DC_SHAPE', 'M_BTN_TYPE', 'M_BTN_CLR',
      'M_ZIP_TYPE', 'M_ZIP_COL', 'M_PATCH_STYLE', 'M_PATCHE_TYPE', 'M_HTRF_STYLE',
      'M_HTRF_TYPE', 'M_PRINT_TYPE', 'M_PRINT_STYLE', 'M_PRINT_PLACEMENT',
      'M_EMBROIDERY_STYLE', 'M_EMB_TYPE', 'M_EMB_PLACEMENT', 'M_WASH',
      'AGE GROUP', 'SEGMENT', 'ARTICLE FASHION TYPE', 'COST', 'MRP',
      'VENDOR-NM', 'ARTICLE WEIGHT', 'ARTICLE DIMENSION',
    ];

    const row4 = ws.addRow(labels);
    row4.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FF000000' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFBBDEFB' } };
      cell.alignment = { horizontal: 'center' };
    });

    // Row 5 empty + sample row 6
    ws.addRow([]);
    ws.addRow(['MENS', 'MW', 'MW_TEES_FS', 1, 1, 1, 1, 1, 1, 1, null, null, 1, null, 1, null, null, null, null, 1, 1, null, null, null, 1, 1, 1, 1, 1, null, 1, null, 1, null, null, null, null, null, null, null, null, null, null, 1, 1, 1, null, null, null, 1, 1, 1, 1, 1, 1, 1, 1, 1]);

    // Note
    ws.addRow([]);
    const noteRow = ws.addRow(['⚠ NOTE: Row 3 = SAP Keys, Row 4 = Labels, Row 5 = empty, Row 6+ = data. Use 1 for active/visible, leave blank for inactive/hidden.']);
    ws.mergeCells(`A${noteRow.number}:BF${noteRow.number}`);
    noteRow.getCell(1).font = { italic: true, size: 10 };
    noteRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="MANDATORY_GRID_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[MandatoryGrid] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/mandatory-grid/upload
 */
export const uploadMandatoryGrid = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded' });
      return;
    }

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);
    const ws = wb.worksheets[0];

    // Row 3 = SAP keys, Row 4 = labels, Row 5 = empty, Row 6+ = data
    const sapKeyRow = ws.getRow(3);
    const labelRow  = ws.getRow(4);

    // Build column index → { sapKey, label }
    const colMeta: Record<number, { sapKey: string; label: string }> = {};
    sapKeyRow.eachCell({ includeEmpty: false }, (cell: any, col: number) => {
      if (col <= 3) return; // skip DIV, SUB-DIV, MAJOR_CATEGORY
      const rawSap = cell.value;
      // Handle formula cells
      const sapKey = typeof rawSap === 'object' && rawSap !== null && 'result' in rawSap
        ? String(rawSap.result).trim()
        : String(rawSap ?? '').trim();
      if (!sapKey) return;

      const rawLabel = labelRow.getCell(col).value;
      const label = typeof rawLabel === 'object' && rawLabel !== null && 'result' in rawLabel
        ? String(rawLabel.result).trim()
        : String(rawLabel ?? '').trim();

      colMeta[col] = { sapKey, label };
    });

    console.log(`[MandatoryGrid] Detected ${Object.keys(colMeta).length} attribute columns`);

    // Parse data rows (row 6+)
    type FlatRecord = {
      major_category: string;
      div: string | null;
      sub_div: string | null;
      sap_key: string;
      label: string | null;
      is_active: boolean;
    };

    const flatRows: FlatRecord[] = [];
    let skipped = 0;

    ws.eachRow({ includeEmpty: false }, (row: any, rowNum: number) => {
      if (rowNum <= 5) return; // skip header rows

      const rawMajCat = row.getCell(3).value;
      const majorCategory = String(rawMajCat ?? '').trim();
      if (!majorCategory) { skipped++; return; }

      const div    = String(row.getCell(1).value ?? '').trim() || null;
      const subDiv = String(row.getCell(2).value ?? '').trim() || null;

      for (const [colStr, { sapKey, label }] of Object.entries(colMeta)) {
        const col = Number(colStr);
        const cellVal = row.getCell(col).value;
        const isActive = cellVal === 1 || cellVal === '1' || cellVal === true;
        flatRows.push({ major_category: majorCategory, div, sub_div: subDiv, sap_key: sapKey, label, is_active: isActive });
      }
    });

    const totalRows = flatRows.length;
    const categoriesCount = new Set(flatRows.map(r => r.major_category)).size;
    const activeCount = flatRows.filter(r => r.is_active).length;

    console.log(`[MandatoryGrid] Parsed ${totalRows} records, ${categoriesCount} categories, ${activeCount} active`);

    // TRUNCATE + batch INSERT
    await prisma.$executeRaw`TRUNCATE TABLE maj_cat_mandatory_grid RESTART IDENTITY`;

    const BATCH = 500;
    for (let i = 0; i < flatRows.length; i += BATCH) {
      const batch = flatRows.slice(i, i + BATCH);
      const values = batch.map(r =>
        `(${[
          `'${r.major_category.replace(/'/g, "''")}'`,
          r.div    ? `'${r.div.replace(/'/g, "''")}'`    : 'NULL',
          r.sub_div ? `'${r.sub_div.replace(/'/g, "''")}'` : 'NULL',
          `'${r.sap_key.replace(/'/g, "''")}'`,
          r.label  ? `'${r.label.replace(/'/g, "''")}'`  : 'NULL',
          r.is_active ? 'true' : 'false',
          'NOW()',
        ].join(',')})`
      ).join(',');

      await prisma.$executeRawUnsafe(`
        INSERT INTO maj_cat_mandatory_grid
          (major_category, div, sub_div, sap_key, label, is_active, uploaded_at)
        VALUES ${values}
        ON CONFLICT (major_category, sap_key) DO UPDATE SET
          div        = EXCLUDED.div,
          sub_div    = EXCLUDED.sub_div,
          label      = EXCLUDED.label,
          is_active  = EXCLUDED.is_active,
          uploaded_at = NOW()
      `);
    }

    // Save meta
    const meta = {
      uploadedAt:      new Date().toISOString(),
      fileName:        req.file.originalname,
      totalRows:       categoriesCount,                  // Excel data rows = distinct major categories
      attributesCount: Object.keys(colMeta).length,     // number of SAP key columns in Excel
      activeMappings:  activeCount,                     // active (major_category, sap_key) pairs
      totalMappings:   totalRows,                       // total (major_category, sap_key) pairs
      categoriesCount,
      skippedRows:     skipped,
    };
    const metaDir = path.join(process.cwd(), 'data');
    if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });
    fs.writeFileSync(MAJ_CAT_MANDATORY_META_FILE, JSON.stringify(meta, null, 2), 'utf-8');

    // Flush the RFC service cache so next SAP sync uses the freshly uploaded grid
    invalidateMandatoryGridCache();
    invalidateFieldVisibilityCache(); // also flush description-builder collar visibility cache

    console.log(`[MandatoryGrid] Done — ${categoriesCount} major categories, ${Object.keys(colMeta).length} SAP columns, ${activeCount} active mappings`);

    res.json({
      success: true,
      message: `Mandatory grid uploaded. ${categoriesCount} major categories × ${Object.keys(colMeta).length} attribute columns = ${activeCount} active field mappings.`,
      data: meta,
    });
  } catch (error: any) {
    console.error('[MandatoryGrid] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/mandatory-grid/download
 * Exports the current maj_cat_mandatory_grid rows as .xlsx in the same pivot
 * format as the template: Row 1 = title, Row 2 = empty, Row 3 = SAP keys,
 * Row 4 = labels, Row 5 = empty, Row 6+ = data (1 = active, empty = inactive).
 */
export const downloadMandatoryGridData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');

    // Fetch all rows ordered by major_category so we can pivot them
    const rows = await prisma.$queryRaw<{
      major_category: string;
      div: string | null;
      sub_div: string | null;
      sap_key: string;
      label: string | null;
      is_active: boolean;
    }[]>`
      SELECT major_category, div, sub_div, sap_key, label, is_active
      FROM maj_cat_mandatory_grid
      ORDER BY major_category, sap_key
    `;

    // Preserve the canonical column order from the template
    const SAP_KEY_ORDER = [
      'M_FAB_DIV', 'M_YARN', 'M_YARN-02', 'M_WEAVE_2', 'M_FAB', 'M_FAB2',
      'M_COMPOSITION', 'M_COUNT', 'M_CONSTRUCTION', 'M_LYCRA', 'M_FINISH',
      'M_GSM', 'M_OUNZ', 'M_WIDTH', 'M_COLLAR', 'M_COLLAR_STYLE',
      'M_NECK_BAND_STYLE', 'M_NECK_BAND', 'M_PLACKET', 'M_BLT_MAIN_STYLE',
      'M_SUB_STYLE_BLT', 'M_SLEEVES_MAIN_STYLE', 'M_SLEEVE_FOLD', 'M_BTM_FOLD',
      'M_NO_OF_POCKET', 'M_POCKET', 'M_EXTRA_POCKET', 'M_FIT', 'M_PATTERN',
      'M_LENGTH', 'M_DC_SUB_STYLE', 'M_DC_SHAPE', 'M_BTN_MAIN_MVGR', 'M_BTN_CLR',
      'M_ZIP', 'M_ZIP_COL', 'M_PATCH_TYPE', 'M_PATCHES', 'M_HTRF_STYLE',
      'M_HTRF_TYPE', 'M_PRINT_TYPE', 'M_PRINT_STYLE', 'M_PRINT_PLACEMENT',
      'M_EMBROIDERY', 'M_EMB_TYPE', 'M_EMB_PLACEMENT', 'M_WASH',
      'M_AGE_GROUP', 'PRICE_BAND_CATEGORY', 'FASHION_GRADE', 'PURCH_PRICE', 'MRP',
      'VENDOR-NM', 'G_WEIGHT', 'ARTICLE DIMENSION',
    ];

    // Build set of all sap_keys present in DB; append any extras not in the canonical list
    const dbKeys = [...new Set(rows.map(r => r.sap_key))];
    const extras = dbKeys.filter(k => !SAP_KEY_ORDER.includes(k));
    const allKeys = [...SAP_KEY_ORDER.filter(k => dbKeys.includes(k)), ...extras];

    // Collect label per sap_key (any row that has one)
    const keyLabel: Record<string, string> = {};
    for (const r of rows) {
      if (r.label && !keyLabel[r.sap_key]) keyLabel[r.sap_key] = r.label;
    }

    // Pivot: major_category → { div, sub_div, sap_key → is_active }
    type McRow = { div: string | null; sub_div: string | null; cells: Record<string, boolean> };
    const pivot: Record<string, McRow> = {};
    for (const r of rows) {
      if (!pivot[r.major_category]) {
        pivot[r.major_category] = { div: r.div, sub_div: r.sub_div, cells: {} };
      }
      pivot[r.major_category].cells[r.sap_key] = r.is_active;
    }

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('MANDATORY-GRID-DATA');

    // Row 1 — title
    const totalCols = 3 + allKeys.length;
    ws.mergeCells(1, 1, 1, totalCols);
    const titleCell = ws.getCell('A1');
    titleCell.value = 'MAJOR CATEGORY WISE MANDATORY GRID DATA';
    titleCell.font = { bold: true, size: 13 };
    titleCell.alignment = { horizontal: 'center' };
    ws.getRow(1).height = 22;

    // Row 2 — empty
    ws.addRow([]);

    // Row 3 — SAP keys
    const sapKeyRow = ws.addRow(['DIV', 'SUB-DIV', 'MAJOR_CATEGORY', ...allKeys]);
    sapKeyRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    // Row 4 — labels (fall back to sap_key when no label stored)
    const labelRow = ws.addRow(['DIV', 'SUB-DIV', 'MAJOR_CATEGORY', ...allKeys.map(k => keyLabel[k] || k)]);
    labelRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FF000000' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFBBDEFB' } };
      cell.alignment = { horizontal: 'center' };
    });

    // Row 5 — empty
    ws.addRow([]);

    // Row 6+ — data rows
    for (const [majCat, mcRow] of Object.entries(pivot)) {
      const rowData = [
        mcRow.div ?? '',
        mcRow.sub_div ?? '',
        majCat,
        ...allKeys.map(k => (mcRow.cells[k] ? 1 : null)),
      ];
      ws.addRow(rowData);
    }

    // Auto column widths
    ws.getColumn(1).width = 10;
    ws.getColumn(2).width = 14;
    ws.getColumn(3).width = 22;
    for (let i = 4; i <= totalCols; i++) ws.getColumn(i).width = 18;

    const today = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="MANDATORY_GRID_DATA_${today}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[MandatoryGrid] Download error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// MODIFY LOGS
// ═══════════════════════════════════════════════════════

function buildModifyLogsWhere(q: Record<string, string | undefined>): object {
    const { articleNumber, labelName, modifiedByName, modifiedByEmail, sapStatus, dateFrom, dateTo, search } = q;
    const andConditions: object[] = [];

    if (articleNumber)   andConditions.push({ articleNumber:   { contains: articleNumber,   mode: 'insensitive' } });
    if (labelName)       andConditions.push({ labelName:       { contains: labelName,       mode: 'insensitive' } });
    if (modifiedByName)  andConditions.push({ modifiedByName:  { contains: modifiedByName,  mode: 'insensitive' } });
    if (modifiedByEmail) andConditions.push({ modifiedByEmail: { contains: modifiedByEmail, mode: 'insensitive' } });
    if (sapStatus === 'FAILED') andConditions.push({ NOT: { sapStatus: 'SUCCESS' } });
    else if (sapStatus)         andConditions.push({ sapStatus });

    if (dateFrom || dateTo) {
        const dateFilter: Record<string, Date> = {};
        if (dateFrom) dateFilter.gte = new Date(dateFrom);
        if (dateTo) {
            const to = new Date(dateTo);
            to.setHours(23, 59, 59, 999);
            dateFilter.lte = to;
        }
        andConditions.push({ modifiedAt: dateFilter });
    }

    if (search) {
        andConditions.push({
            OR: [
                { articleNumber:   { contains: search, mode: 'insensitive' } },
                { labelName:       { contains: search, mode: 'insensitive' } },
                { oldValue:        { contains: search, mode: 'insensitive' } },
                { newValue:        { contains: search, mode: 'insensitive' } },
                { modifiedByName:  { contains: search, mode: 'insensitive' } },
                { modifiedByEmail: { contains: search, mode: 'insensitive' } },
            ],
        });
    }

    return andConditions.length > 0 ? { AND: andConditions } : {};
}

/**
 * GET /api/admin/modify-logs/groups — one entry per save (modificationGroupId), newest first.
 * A save is listed when any of its rows match the filters; `rows` holds the WHOLE save.
 */
export async function getModifyLogGroups(req: Request, res: Response) {
    const q = req.query as Record<string, string | undefined>;
    const pageNum  = Math.max(1, parseInt(q.page  ?? '1',  10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(q.limit ?? '20', 10) || 20));
    const where = buildModifyLogsWhere(q) as any;

    const [allGroups, pageGroups, totalChanges, failedChanges] = await withPrismaRetry(() =>
        Promise.all([
            prisma.modifyLog.groupBy({ by: ['modificationGroupId'], where }),
            prisma.modifyLog.groupBy({
                by: ['modificationGroupId'],
                where,
                _max: { modifiedAt: true },
                orderBy: { _max: { modifiedAt: 'desc' } },
                skip: (pageNum - 1) * limitNum,
                take: limitNum,
            }),
            prisma.modifyLog.count({ where }),
            prisma.modifyLog.count({ where: { AND: [where, { NOT: { sapStatus: 'SUCCESS' } }] } }),
        ])
    );

    const ids = pageGroups.map((g) => g.modificationGroupId);
    const rows = ids.length
        ? await withPrismaRetry(() =>
            prisma.modifyLog.findMany({
                where: { modificationGroupId: { in: ids } },
                orderBy: { id: 'asc' },
            })
        )
        : [];

    const byGroup = new Map<string, typeof rows>();
    for (const r of rows) {
        const list = byGroup.get(r.modificationGroupId) ?? [];
        list.push(r);
        byGroup.set(r.modificationGroupId, list);
    }

    const data = ids.map((id) => {
        const groupRows = byGroup.get(id) ?? [];
        const first = groupRows[0];
        return {
            modificationGroupId: id,
            articleNumber: first?.articleNumber ?? '',
            modifiedByName: first?.modifiedByName ?? '',
            modifiedByEmail: first?.modifiedByEmail ?? '',
            modifiedAt: (pageGroups.find((g) => g.modificationGroupId === id)?._max.modifiedAt ?? first?.modifiedAt) as Date,
            fieldCount: groupRows.length,
            failedCount: groupRows.filter((r) => r.sapStatus !== 'SUCCESS').length,
            rows: groupRows,
        };
    });

    return res.json({
        data,
        total: allGroups.length,
        totalChanges,
        failedChanges,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(allGroups.length / limitNum),
    });
}

export async function getModifyLogs(req: Request, res: Response) {
    const q = req.query as Record<string, string | undefined>;
    const pageNum  = Math.max(1, parseInt(q.page  ?? '1',  10) || 1);
    const limitNum = Math.min(10000, Math.max(1, parseInt(q.limit ?? '50', 10) || 50));
    const skip     = (pageNum - 1) * limitNum;
    const where    = buildModifyLogsWhere(q) as any;

    const [total, logs] = await withPrismaRetry(() =>
        prisma.$transaction([
            prisma.modifyLog.count({ where }),
            prisma.modifyLog.findMany({
                where,
                orderBy: { modifiedAt: 'desc' },
                skip,
                take: limitNum,
            }),
        ])
    );

    return res.json({
        data: logs,
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
    });
}

export async function getModifyLogsByGroup(req: Request, res: Response) {
    const { groupId } = req.params;
    if (!groupId) return res.status(400).json({ error: 'groupId is required' });

    const logs = await withPrismaRetry(() =>
        prisma.modifyLog.findMany({
            where: { modificationGroupId: groupId },
            orderBy: { modifiedAt: 'asc' },
        })
    );

    return res.json({ data: logs });
}

// ─── National Grid Master ──────────────────────────────────────────────────

export async function getNationalGrid(req: Request, res: Response) {
    const { attributeName, page = '1', limit = '100' } = req.query as Record<string, string>;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(500, Math.max(1, parseInt(limit, 10) || 100));
    const skip = (pageNum - 1) * limitNum;

    const where: any = { isActive: true };
    if (attributeName) where.attributeName = attributeName;

    const [total, rows] = await withPrismaRetry(() =>
        prisma.$transaction([
            prisma.nationalGridMaster.count({ where }),
            prisma.nationalGridMaster.findMany({
                where,
                orderBy: [{ attributeName: 'asc' }, { code: 'asc' }],
                skip,
                take: limitNum,
            }),
        ])
    );

    return res.json({ data: rows, total, page: pageNum, limit: limitNum, totalPages: Math.ceil(total / limitNum) });
}

export async function importNationalGrid(req: Request, res: Response) {
    // Accepts a JSON body: { rows: [{ attributeName, code, fullForm? }] }
    // Full replacement: deletes ALL existing rows then inserts the new set in a transaction.
    const rows = req.body?.rows;
    if (!Array.isArray(rows) || rows.length === 0) {
        return res.status(400).json({ error: 'rows array is required' });
    }

    const valid = rows.filter(
        (r: any) => typeof r.attributeName === 'string' && r.attributeName && typeof r.code === 'string' && r.code,
    );
    if (valid.length === 0) return res.status(400).json({ error: 'No valid rows (each needs attributeName + code)' });

    // Deduplicate by (attributeName, code) before insert to avoid unique-constraint errors
    const seen = new Set<string>();
    const deduped = valid.filter((r: any) => {
        const key = `${r.attributeName}||${r.code}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });

    // Full replacement inside a transaction: delete all → insert new
    await withPrismaRetry(() =>
        prisma.$transaction(async (tx) => {
            await tx.nationalGridMaster.deleteMany({});
            const BATCH = 200;
            for (let i = 0; i < deduped.length; i += BATCH) {
                const batch = deduped.slice(i, i + BATCH);
                await tx.nationalGridMaster.createMany({
                    data: batch.map((row: any) => ({
                        attributeName: row.attributeName,
                        code: row.code,
                        fullForm: row.fullForm ?? null,
                    })),
                    skipDuplicates: true,
                });
            }
        }, { timeout: 60000 })
    );

    return res.json({ success: true, upserted: deduped.length });
}

export async function downloadNationalGridData(_req: Request, res: Response) {
    try {
        const ExcelJS = require('exceljs');
        const rows = await prisma.nationalGridMaster.findMany({
            orderBy: [{ attributeName: 'asc' }, { code: 'asc' }],
        });

        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet('NATIONAL_GRID');

        // Row 1 — title
        ws.mergeCells('A1:D1');
        const titleCell = ws.getCell('A1');
        titleCell.value = 'MDM NATIONAL GRID - ATTRIBUTE VALUES';
        titleCell.font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
        titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
        titleCell.alignment = { horizontal: 'center' };

        // Row 2 — empty
        ws.addRow([]);

        // Row 3 — headers
        const headerRow = ws.addRow(['M_GRID_NM', 'G_CHILD_GRID_VAL', 'FULL FORM', 'GRID_STATUS']);
        headerRow.eachCell((cell: any) => {
            cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
            cell.alignment = { horizontal: 'center' };
        });

        // Row 4 — empty
        ws.addRow([]);

        // Row 5+ — data
        for (const row of rows) {
            ws.addRow([
                row.attributeName,
                row.code,
                row.fullForm ?? '',
                row.isActive ? 'ACT' : 'INACT',
            ]);
        }

        ws.columns = [{ width: 28 }, { width: 22 }, { width: 36 }, { width: 14 }];

        const filename = `NATIONAL_GRID_${new Date().toISOString().slice(0, 10)}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        await wb.xlsx.write(res);
        res.end();
    } catch (error: any) {
        console.error('[NationalGrid] Download error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
}

// ═══════════════════════════════════════════════════════
// SEGMENT MASTER (maj_cat_segment)
// ═══════════════════════════════════════════════════════

export const getSegmentMasterStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; categories: bigint; last_updated: Date | null }[]>`
      SELECT COUNT(*)::bigint AS total,
             COUNT(DISTINCT major_category)::bigint AS categories,
             MAX(updated_at) AS last_updated
      FROM maj_cat_segment
    `;
    const r = rows[0] ?? { total: 0n, categories: 0n, last_updated: null };
    res.json({
      success: true,
      data: {
        total: Number(r.total),
        categories: Number(r.categories),
        lastUpdated: r.last_updated ? r.last_updated.toISOString() : null,
      },
    });
  } catch (error: any) {
    console.error('[SegmentMaster] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

export const downloadSegmentMasterTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('SEGMENT');

    // Header row
    const headers = ['SUB-DIVISION', 'MAJOR-CATEGORY', 'SEGMENT_TYPE', 'MIN', 'MAX'];
    const headerRow = ws.addRow(headers);
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    // Sample data rows
    ws.addRow(['LN&L', 'L_BRA', 'E', 0, 125]);
    ws.addRow(['LN&L', 'L_BRA', 'V', 126, 175]);
    ws.addRow(['LN&L', 'L_BRA', 'P', 176, 250]);
    ws.addRow(['LN&L', 'L_BRA', 'SP', 251, 999999]);
    ws.addRow([]);
    ws.addRow(['LN&L', 'LW_THRM_UPPER', 'E', 0, 450]);
    ws.addRow(['LN&L', 'LW_THRM_UPPER', 'V', 451, 'ABOVE']);
    // Note: When MAX = ABOVE, that segment gets max=999999 and P, SP rows for this MC are dropped

    ws.addRow([]);
    const noteRow = ws.addRow(['⚠ NOTE: When MAX = "ABOVE", that row gets max=999999 and all further segments for that MAJOR-CATEGORY are skipped.']);
    ws.mergeCells(`A${noteRow.number}:E${noteRow.number}`);
    noteRow.getCell(1).font = { italic: true, size: 10 };
    noteRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };

    ws.columns = [{ width: 18 }, { width: 22 }, { width: 16 }, { width: 12 }, { width: 14 }];

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="SEGMENT_MASTER_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[SegmentMaster] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

export const exportSegmentMaster = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{
      sub_division: string;
      major_category: string;
      segment_type: string;
      min: number;
      max: number;
    }[]>`
      SELECT sub_division, major_category, segment_type, min, max
      FROM maj_cat_segment
      ORDER BY major_category, CASE segment_type WHEN 'E' THEN 1 WHEN 'V' THEN 2 WHEN 'P' THEN 3 WHEN 'SP' THEN 4 ELSE 5 END
    `;

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('SEGMENT');

    const headers = ['SUB-DIVISION', 'MAJOR-CATEGORY', 'SEGMENT_TYPE', 'MIN', 'MAX'];
    const headerRow = ws.addRow(headers);
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    for (const r of rows) {
      ws.addRow([
        r.sub_division,
        r.major_category,
        r.segment_type,
        Number(r.min),
        Number(r.max) === 999999 ? 'ABOVE' : Number(r.max),
      ]);
    }

    ws.columns = [{ width: 18 }, { width: 22 }, { width: 16 }, { width: 12 }, { width: 14 }];

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="SEGMENT_MASTER_EXPORT.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[SegmentMaster] Export error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

export const uploadSegmentMaster = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.getWorksheet('SEGMENT') ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }

    const cellStr = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };

    // Auto-detect header row (first row with SUB or SEGMENT columns)
    let headerRow = 1;
    for (let r = 1; r <= Math.min(5, ws.rowCount); r++) {
      const row = ws.getRow(r);
      const line = [1, 2, 3, 4, 5].map((c) => cellStr(row, c).toUpperCase()).join(' ');
      if (line.includes('SUB') && (line.includes('MAJOR') || line.includes('MC') || line.includes('SEGMENT'))) {
        headerRow = r;
        break;
      }
    }

    // Detect column positions from header row
    let cSub = 1, cMc = 2, cSeg = 3, cMin = 4, cMax = 5;
    const hdr = ws.getRow(headerRow);
    for (let c = 1; c <= 10; c++) {
      const h = cellStr(hdr, c).toUpperCase().replace(/[-_ ]/g, '');
      if (h.includes('SUB')) cSub = c;
      else if (h.includes('MAJOR') || h === 'MC' || h.includes('MAJCAT')) cMc = c;
      else if (h.includes('SEGMENT') && !h.includes('MIN') && !h.includes('MAX')) cSeg = c;
      else if (h === 'MIN' || h === 'MINPRICE' || h === 'MINIMUM') cMin = c;
      else if (h === 'MAX' || h === 'MAXPRICE' || h === 'MAXIMUM') cMax = c;
    }

    type SegRow = { sub_division: string; major_category: string; segment_type: string; min: number; max: number };
    const allRows: SegRow[] = [];
    let skipped = 0;

    for (let r = headerRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const sub = cellStr(row, cSub);
      const mc  = cellStr(row, cMc);
      const seg = cellStr(row, cSeg).toUpperCase();
      const minRaw = cellStr(row, cMin);
      const maxRaw = cellStr(row, cMax);

      if (!mc || !seg) { skipped++; continue; }

      const minVal = minRaw === '' ? 0 : Number(minRaw.replace(/[^0-9.-]/g, ''));
      const isAbove = maxRaw.toUpperCase() === 'ABOVE' || maxRaw.toUpperCase() === 'INFINITY' || maxRaw === '∞';
      const maxVal  = isAbove ? 999999 : Number(maxRaw.replace(/[^0-9.-]/g, ''));

      if (isNaN(minVal) || isNaN(maxVal)) { skipped++; continue; }

      allRows.push({ sub_division: sub, major_category: mc, segment_type: seg, min: minVal, max: maxVal });
    }

    // Apply ABOVE logic: group by major_category, stop adding rows after ABOVE hit
    const grouped = new Map<string, SegRow[]>();
    for (const r of allRows) {
      const key = r.major_category.toUpperCase();
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push(r);
    }

    const finalRows: SegRow[] = [];
    for (const rows of grouped.values()) {
      let done = false;
      for (const r of rows) {
        if (done) { skipped++; continue; }
        finalRows.push(r);
        if (r.max === 999999) done = true;
      }
    }

    if (finalRows.length === 0) {
      res.status(400).json({ success: false, error: 'No valid rows found in the Excel file.' });
      return;
    }

    // Replace table: truncate + batch insert
    await prisma.$executeRaw`TRUNCATE TABLE maj_cat_segment RESTART IDENTITY`;

    const now = new Date();
    const BATCH = 500;
    for (let i = 0; i < finalRows.length; i += BATCH) {
      const batch = finalRows.slice(i, i + BATCH);
      // Build VALUES string
      const values = batch.map((r) =>
        `(${[
          `'${r.sub_division.replace(/'/g, "''")}'`,
          `'${r.major_category.replace(/'/g, "''")}'`,
          `'${r.segment_type.replace(/'/g, "''")}'`,
          r.min,
          r.max,
          `'${now.toISOString()}'`,
          `'${now.toISOString()}'`,
        ].join(', ')})`
      ).join(', ');
      await prisma.$executeRawUnsafe(
        `INSERT INTO maj_cat_segment (sub_division, major_category, segment_type, min, max, created_at, updated_at) VALUES ${values}`
      );
    }

    console.log(`[SegmentMaster] Replaced table with ${finalRows.length} rows (${skipped} skipped)`);

    res.json({
      success: true,
      message: `Segment master updated: ${finalRows.length} rows inserted${skipped > 0 ? `, ${skipped} rows skipped` : ''}.`,
      data: {
        total: finalRows.length,
        categories: grouped.size,
        skipped,
        lastUpdated: now.toISOString(),
      },
    });
  } catch (error: any) {
    console.error('[SegmentMaster] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// BASIC ACCESSORIES (basic_trim_cost_master + basic_trim_cost_component)
//
// The "MAJ CAT WISE BASIC ACCESSORIES DETAILS" workbook as an Expense master:
// per-piece consumption (QTY), RATE and VALUE for every basic trim and packing
// accessory, one row per major category. Template / Download Data / Upload all
// speak the workbook's own two-sheet layout (see BA_SHEETS below), so a file
// downloaded here can be edited and uploaded straight back.
//
// Storage is the pair of tables scripts/import-basic-trim-cost-master.ts already
// fills: one master row per MAJ CAT (the totals) plus one component row per
// accessory (qty / rate / value). Upload upserts BY MAJ CAT — it does not
// truncate — so a partial workbook updates only the categories it contains.
// ═══════════════════════════════════════════════════════

type BasicAccessorySpec = {
  /** Stored in basic_trim_cost_component.component. */
  key: string;
  /** The workbook's group header over that component's QTY/RATE/VALUE triplet. */
  label: string;
  /** Column letter of the group's QTY cell; RATE and VALUE follow it. */
  startCol: string;
};

const BA_TRIM_COMPONENTS: BasicAccessorySpec[] = [
  { key: 'BUTTON',        label: 'BUTTON',               startCol: 'F' },
  { key: 'ZIPPER',        label: 'ZIPPER',               startCol: 'I' },
  { key: 'ELASTIC',       label: 'ELASTIC',              startCol: 'L' },
  { key: 'LACE',          label: 'LACE',                 startCol: 'O' },
  { key: 'DRAW_CORD',     label: 'DRAW CORD',            startCol: 'R' },
  { key: 'HOOK_AND_LOOP', label: 'HOOK & LOOP (VELCRO)', startCol: 'U' },
  { key: 'INTERLINING',   label: 'INTERLINING',          startCol: 'X' },
];

const BA_PACKAGING_COMPONENTS: BasicAccessorySpec[] = [
  { key: 'POLY_BAG',     label: 'POLY BAG',                    startCol: 'D' },
  { key: 'PRICE_TAG',    label: 'PRICE TAG / BIN CARD',        startCol: 'G' },
  { key: 'KIMBALL_TAG',  label: 'KIMBALL TAG / BUTTERFLY PIN', startCol: 'J' },
  { key: 'HANGER',       label: 'HANGER',                      startCol: 'M' },
  { key: 'TISSUE_PAPER', label: 'TISSUE PAPER',                startCol: 'P' },
  { key: 'CARTON',       label: 'CARTON (PACKING SHARE)',      startCol: 'S' },
];

/**
 * The two sheets do NOT share a geometry, so each carries its own. The packaging
 * sheet mirrors the "BASIC PACKAGING COST" workbook exactly: DIV/SUB DIV/MAJ CAT
 * in A/B/C, the group-header band on row 3, the QTY/RATE/VALUE header on row 5
 * and data from row 6. The legacy trims sheet keeps its own offset layout
 * (columns C..AA, header row 3). Upload does not rely on either — it locates the
 * header by finding the "MAJ CAT" cell, so both geometries import fine.
 */
const BA_SHEETS = {
  trims: {
    name: 'ACC LIST',
    kind: 'TRIM' as const,
    title: 'ACC DETAILS WITH PER PC CONSUMPTION WITH PER PC RATE  (BASIC TRIMS)',
    components: BA_TRIM_COMPONENTS,
    titleRow: 1,
    headerRow: 3,
    firstDataRow: 4,
    divCol: 'C',
    subDivCol: 'D',
    majCatCol: 'E',
    /** Column holding TOTAL VALUE PER PC — the sum of every group's VALUE. */
    totalCol: 'AA',
    totalLabel: 'TOTAL VALUE PER PC (RS)',
    threadCol: null as string | null,
    basicTrimsCol: null as string | null,
    lastCol: 'AA',
    notes: [
      'LEGEND:',
      'Blue figures (Qty & Rate) are ILLUSTRATIVE / TYPICAL INDUSTRY-STANDARD DRAFT BENCHMARKS (e.g. a full-sleeve shirt ~ 12 buttons @ Rs 0.30/pc) - NOT your confirmed vendor rates.',
      'Grey "-" = item not typically used on this garment type. Change to a number and it will compute automatically once you overwrite the Qty/Rate.',
      '"VALUE (RS) = QTY x RATE" and "TOTAL VALUE PER PC" are live formulas - edit Qty or Rate and totals update automatically.',
      'MANDATORY: Please have your vendor / costing team verify and overwrite every Qty and Rate cell with actual confirmed figures before using this sheet for costing, purchase orders, or vendor payments.',
      'Covers basic trims only (Button, Zipper, Elastic, Lace, Draw Cord, Hook & Loop, Interlining).',
    ],
  },
  packaging: {
    name: 'Sheet1',
    kind: 'PACKAGING' as const,
    title: 'PACKING ACC DETAILS WITH PER PC CONSUMPTION WITH PER PC RATE',
    components: BA_PACKAGING_COMPONENTS,
    titleRow: 3,
    headerRow: 5,
    firstDataRow: 6,
    divCol: 'A',
    subDivCol: 'B',
    majCatCol: 'C',
    totalCol: 'V',
    totalLabel: 'TOTAL VALUE PER PC (RS)',
    threadCol: 'W' as string | null,
    basicTrimsCol: 'X' as string | null,
    lastCol: 'X',
    // The source workbook carries no legend block, and the template mirrors it.
    notes: [] as string[],
  },
};

type BasicAccessorySheet = typeof BA_SHEETS.trims | typeof BA_SHEETS.packaging;

type BasicAccessoryCell = { qty: number | null; rate: number | null; value: number | null };

type BasicAccessoryRow = {
  div: string | null;
  subDiv: string | null;
  majCat: string;
  threadCost: number | null;
  basicTrimsCost: number | null;
  /** component key -> its cells, for both kinds. */
  components: Record<string, BasicAccessoryCell>;
};

/** Column letter for a 1-based index (1 = 'A', 27 = 'AA'). */
function baColLetter(index: number): string {
  let out = '';
  let i = index;
  while (i > 0) {
    const rem = (i - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    i = Math.floor((i - 1) / 26);
  }
  return out;
}

/** 1-based index of a column letter ('A' = 1, 'AA' = 27). */
function baColIndex(col: string): number {
  let index = 0;
  for (const ch of col) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index;
}

/** Shifts a column letter right by n ('F' + 1 = 'G', 'Z' + 1 = 'AA'). */
function baShiftCol(col: string, n: number): string {
  let index = 0;
  for (const ch of col) index = index * 26 + (ch.charCodeAt(0) - 64);
  index += n;
  let out = '';
  while (index > 0) {
    const rem = (index - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    index = Math.floor((index - 1) / 26);
  }
  return out;
}

/** The workbook writes "-" for "this accessory isn't used on this garment". */
const BA_NOT_APPLICABLE = '-';

function baNum(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Number(n.toFixed(4)) : null;
}

/**
 * Writes one sheet of the workbook — used for both the blank template (a single
 * example row) and the full data export, which differ only in `rows`.
 */
function buildBasicAccessoriesSheet(wb: any, sheet: BasicAccessorySheet, rows: BasicAccessoryRow[]): void {
  const ws = wb.addWorksheet(sheet.name);

  const blue = (cell: any) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  };

  // Title band — the sheet name over DIV..MAJ CAT, then one merged header per
  // accessory over its QTY/RATE/VALUE triplet.
  const titleRow = ws.getRow(sheet.titleRow);
  titleRow.getCell(sheet.divCol).value = sheet.title;
  blue(titleRow.getCell(sheet.divCol));
  // The packaging source workbook leaves the title cell unmerged; only merge it
  // across DIV..MAJ CAT for the legacy trims sheet, which does merge it.
  if (sheet.kind === 'TRIM') {
    ws.mergeCells(`${sheet.divCol}${sheet.titleRow}:${sheet.majCatCol}${sheet.titleRow}`);
  }
  for (const c of sheet.components) {
    titleRow.getCell(c.startCol).value = c.label;
    blue(titleRow.getCell(c.startCol));
    ws.mergeCells(`${c.startCol}${sheet.titleRow}:${baShiftCol(c.startCol, 2)}${sheet.titleRow}`);
  }
  titleRow.getCell(sheet.totalCol).value = 'TOTAL';
  blue(titleRow.getCell(sheet.totalCol));
  titleRow.height = 30;

  // The per-column header. (The row between it and the title band stays blank.)
  const headerRow = ws.getRow(sheet.headerRow);
  headerRow.getCell(sheet.divCol).value = 'DIV';
  headerRow.getCell(sheet.subDivCol).value = 'SUB DIV';
  headerRow.getCell(sheet.majCatCol).value = 'MAJ CAT';
  for (const c of sheet.components) {
    headerRow.getCell(c.startCol).value = 'PER PC CONSUMPTION (QTY)';
    headerRow.getCell(baShiftCol(c.startCol, 1)).value = 'RATE (RS PER UNIT)';
    headerRow.getCell(baShiftCol(c.startCol, 2)).value = 'VALUE (RS) = QTY x RATE';
  }
  headerRow.getCell(sheet.totalCol).value = sheet.totalLabel;
  if (sheet.threadCol) headerRow.getCell(sheet.threadCol).value = 'THREAD COST';
  if (sheet.basicTrimsCol) headerRow.getCell(sheet.basicTrimsCol).value = 'BASIC & TRIMS COST';
  headerRow.eachCell({ includeEmpty: false }, (cell: any) => blue(cell));
  headerRow.height = 42;

  // Data rows. VALUE and TOTAL stay live formulas, exactly as in the source
  // workbook, so editing a Qty or Rate re-costs the sheet in place.
  rows.forEach((r, i) => {
    const rowNo = sheet.firstDataRow + i;
    const row = ws.getRow(rowNo);
    row.getCell(sheet.divCol).value = r.div ?? '';
    row.getCell(sheet.subDivCol).value = r.subDiv ?? '';
    row.getCell(sheet.majCatCol).value = r.majCat;

    const valueRefs: string[] = [];
    for (const c of sheet.components) {
      const cell = r.components[c.key];
      const qtyCol = c.startCol;
      const rateCol = baShiftCol(c.startCol, 1);
      const valCol = baShiftCol(c.startCol, 2);
      valueRefs.push(`${valCol}${rowNo}`);

      if (!cell || (cell.qty === null && cell.rate === null)) {
        row.getCell(qtyCol).value = BA_NOT_APPLICABLE;
        row.getCell(rateCol).value = BA_NOT_APPLICABLE;
        row.getCell(valCol).value = BA_NOT_APPLICABLE;
        continue;
      }
      row.getCell(qtyCol).value = cell.qty ?? 0;
      row.getCell(rateCol).value = cell.rate ?? 0;
      row.getCell(valCol).value = { formula: `${qtyCol}${rowNo}*${rateCol}${rowNo}`, result: cell.value ?? undefined };
    }

    // Cache the result too: the formula recomputes in Excel, but a reader that
    // does not evaluate formulas would otherwise show this column blank.
    const totalResult = sheet.components.reduce((sum, c) => {
      const v = r.components[c.key]?.value;
      return typeof v === 'number' ? sum + v : sum;
    }, 0);
    row.getCell(sheet.totalCol).value = {
      formula: valueRefs.map((ref) => `IF(ISNUMBER(${ref}),${ref},0)`).join('+'),
      result: Number(totalResult.toFixed(4)),
    };
    if (sheet.threadCol) row.getCell(sheet.threadCol).value = r.threadCost ?? '';
    if (sheet.basicTrimsCol) row.getCell(sheet.basicTrimsCol).value = r.basicTrimsCost ?? '';
  });

  // Legend / mandatory-verification notes, two blank rows below the data.
  const firstNoteRow = sheet.firstDataRow + rows.length + 2;
  sheet.notes.forEach((note, i) => {
    const rowNo = firstNoteRow + i;
    const cell = ws.getRow(rowNo).getCell('C');
    cell.value = note;
    cell.font = note.startsWith('MANDATORY')
      ? { bold: true, size: 10, color: { argb: 'FF9C0006' } }
      : { bold: i === 0, italic: i > 0, size: 10 };
    if (note.startsWith('MANDATORY')) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };
    }
    ws.mergeCells(`C${rowNo}:${sheet.lastCol}${rowNo}`);
  });

  ws.getColumn(sheet.divCol).width = 12;
  ws.getColumn(sheet.subDivCol).width = 16;
  ws.getColumn(sheet.majCatCol).width = 26;
  for (const c of sheet.components) {
    ws.getColumn(c.startCol).width = 16;
    ws.getColumn(baShiftCol(c.startCol, 1)).width = 14;
    ws.getColumn(baShiftCol(c.startCol, 2)).width = 16;
  }
  ws.getColumn(sheet.totalCol).width = 18;
  if (sheet.threadCol) ws.getColumn(sheet.threadCol).width = 14;
  if (sheet.basicTrimsCol) ws.getColumn(sheet.basicTrimsCol).width = 20;
  ws.views = [{ state: 'frozen', xSplit: baColIndex(sheet.majCatCol), ySplit: sheet.headerRow }];
}

/**
 * `sheets` defaults to the full two-sheet workbook (the export). The template
 * passes the packaging sheet alone — the trims sheet is no longer handed out
 * for filling in.
 */
function buildBasicAccessoriesWorkbook(
  rows: BasicAccessoryRow[],
  sheets: BasicAccessorySheet[] = [BA_SHEETS.trims, BA_SHEETS.packaging],
): any {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  for (const sheet of sheets) buildBasicAccessoriesSheet(wb, sheet, rows);
  return wb;
}

/** Every stored row, in the shape the workbook builder wants. */
async function loadBasicAccessoryRows(): Promise<BasicAccessoryRow[]> {
  const masters = await prisma.basicTrimCostMaster.findMany({
    orderBy: [{ div: 'asc' }, { subDiv: 'asc' }, { majCat: 'asc' }],
    include: { components: true },
  });

  return masters.map((m) => {
    const components: Record<string, BasicAccessoryCell> = {};
    for (const c of m.components) {
      components[c.component] = {
        qty: c.qty === null ? null : Number(c.qty),
        rate: c.rate === null ? null : Number(c.rate),
        value: c.value === null ? null : Number(c.value),
      };
    }
    return {
      div: m.div,
      subDiv: m.subDiv,
      majCat: m.majCat,
      threadCost: m.threadCost === null ? null : Number(m.threadCost),
      basicTrimsCost: m.basicTrimsCost === null ? null : Number(m.basicTrimsCost),
      components,
    };
  });
}

/** GET /api/admin/basic-accessories/status */
export const getBasicAccessoriesStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const [total, components, lastUpdatedRow, withCost] = await Promise.all([
      prisma.basicTrimCostMaster.count(),
      prisma.basicTrimCostComponent.count(),
      prisma.basicTrimCostMaster.findFirst({ orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } }),
      prisma.basicTrimCostMaster.count({ where: { basicTrimsCost: { not: null } } }),
    ]);

    res.json({
      success: true,
      data: {
        total,
        categories: total,
        components,
        withCost,
        lastUpdated: lastUpdatedRow?.updatedAt ? lastUpdatedRow.updatedAt.toISOString() : null,
      },
    });
  } catch (error: any) {
    console.error('[BasicAccessories] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/basic-accessories/template
 * The "Packaging Master" sheet on its own, with a single example major category
 * filled in — overwrite the example, add your rows under it, upload. The trims
 * ("ACC LIST") sheet is deliberately not included; upload accepts either sheet,
 * so a packaging-only workbook imports fine.
 */
export const downloadBasicAccessoriesTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const example: BasicAccessoryRow = {
      div: 'KIDS',
      subDiv: 'KBW-U',
      majCat: 'IBW_JKT_FS',
      threadCost: 3,
      basicTrimsCost: 9,
      components: {
        POLY_BAG:     { qty: 1,    rate: 0.8, value: 0.8 },
        PRICE_TAG:    { qty: 1,    rate: 0.5, value: 0.5 },
        KIMBALL_TAG:  { qty: 1,    rate: 0.2, value: 0.2 },
        HANGER:       { qty: 1,    rate: 3,   value: 3 },
        TISSUE_PAPER: { qty: 1,    rate: 0.3, value: 0.3 },
        CARTON:       { qty: 0.02, rate: 60,  value: 1.2 },
      },
    };

    const wb = buildBasicAccessoriesWorkbook([example], [BA_SHEETS.packaging]);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="PACKAGING_MASTER_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[BasicAccessories] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** GET /api/admin/basic-accessories/export — every stored row, same layout. */
export const exportBasicAccessories = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await loadBasicAccessoryRows();
    const wb = buildBasicAccessoriesWorkbook(rows);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="BASIC_ACCESSORIES_EXPORT.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[BasicAccessories] Export error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/basic-accessories/upload
 * Bulk update from the workbook. Upserts by MAJ CAT and replaces that category's
 * component breakdown; categories absent from the file are left untouched.
 */
export const uploadBasicAccessories = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    /** Excel cells can hold a formula result or rich text — unwrap to a scalar. */
    const raw = (ws: any, col: string, rowNo: number): unknown => {
      let v = ws.getRow(rowNo).getCell(col).value;
      if (v && typeof v === 'object' && 'richText' in v) {
        return (v as any).richText.map((t: any) => t.text).join('');
      }
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v;
    };
    const str = (ws: any, col: string, rowNo: number): string | null => {
      const v = raw(ws, col, rowNo);
      if (v === null || v === undefined) return null;
      const s = String(v).trim();
      return s && s !== BA_NOT_APPLICABLE ? s : null;
    };
    const num = (ws: any, col: string, rowNo: number): number | null => {
      const v = raw(ws, col, rowNo);
      if (typeof v === 'string' && !/^-?\d/.test(v.trim())) return null;
      return baNum(v);
    };

    /**
     * Find the sheet's geometry instead of assuming it. The packaging workbook
     * puts DIV/SUB DIV/MAJ CAT in A/B/C with the header on row 5, while the older
     * trims layout uses C/D/E with the header on row 3 — locating the "MAJ CAT"
     * cell and reading the component labels out of the band above it imports both
     * without the caller having to say which is which.
     */
    const detectLayout = (ws: any): {
      kind: 'TRIM' | 'PACKAGING';
      headerRow: number;
      divCol: string; subDivCol: string; majCatCol: string;
      components: { key: string; startCol: string }[];
      threadCol: string | null; basicTrimsCol: string | null;
    } | null => {
      const MAX_SCAN_ROWS = 15;
      const MAX_SCAN_COLS = 40;

      let headerRow = 0;
      let majCatIdx = 0;
      outer: for (let r = 1; r <= Math.min(MAX_SCAN_ROWS, ws.rowCount); r++) {
        for (let c = 1; c <= MAX_SCAN_COLS; c++) {
          if (str(ws, c as any, r)?.toUpperCase() === 'MAJ CAT') { headerRow = r; majCatIdx = c; break outer; }
        }
      }
      if (!headerRow) return null;

      const findInRow = (rowNo: number, label: string): number | null => {
        for (let c = 1; c <= MAX_SCAN_COLS; c++) {
          if (str(ws, c as any, rowNo)?.toUpperCase() === label) return c;
        }
        return null;
      };
      // The group band sits a row or two above the header; a merged group header
      // reports the same label for each column it spans, so take the leftmost.
      const findGroupCol = (label: string): number | null => {
        for (let r = Math.max(1, headerRow - 4); r < headerRow; r++) {
          for (let c = 1; c <= MAX_SCAN_COLS; c++) {
            if (str(ws, c as any, r)?.toUpperCase() === label) return c;
          }
        }
        return null;
      };

      const match = (specs: BasicAccessorySpec[]) =>
        specs
          .map((sp) => ({ key: sp.key, col: findGroupCol(sp.label.toUpperCase()) }))
          .filter((x): x is { key: string; col: number } => x.col !== null);

      const pkg = match(BA_PACKAGING_COMPONENTS);
      const trim = match(BA_TRIM_COMPONENTS);
      if (pkg.length === 0 && trim.length === 0) return null;

      const kind: 'TRIM' | 'PACKAGING' = pkg.length >= trim.length ? 'PACKAGING' : 'TRIM';
      const chosen = kind === 'PACKAGING' ? pkg : trim;

      const divIdx = findInRow(headerRow, 'DIV') ?? majCatIdx - 2;
      const subDivIdx = findInRow(headerRow, 'SUB DIV') ?? majCatIdx - 1;
      const threadIdx = findInRow(headerRow, 'THREAD COST');
      const basicIdx = findInRow(headerRow, 'BASIC & TRIMS COST');

      return {
        kind,
        headerRow,
        divCol: baColLetter(divIdx),
        subDivCol: baColLetter(subDivIdx),
        majCatCol: baColLetter(majCatIdx),
        components: chosen.map((x) => ({ key: x.key, startCol: baColLetter(x.col) })),
        threadCol: threadIdx ? baColLetter(threadIdx) : null,
        basicTrimsCol: basicIdx ? baColLetter(basicIdx) : null,
      };
    };

    const rowsByMajCat = new Map<string, BasicAccessoryRow>();
    let skipped = 0;

    const readSheet = (ws: any, layout: NonNullable<ReturnType<typeof detectLayout>>): void => {
      for (let rowNo = layout.headerRow + 1; rowNo <= ws.rowCount; rowNo++) {
        const majCat = str(ws, layout.majCatCol as any, rowNo);
        // Below the data a sheet may carry legend/instruction lines, merged
        // across the full width — so MAJ CAT reads back as the note's text.
        // A real major category is a single code, never a sentence, and never
        // part of a merged range.
        if (!majCat) continue;
        if (ws.getRow(rowNo).getCell(layout.majCatCol).isMerged || /\s/.test(majCat) || majCat.length > 100) {
          continue;
        }
        const key = majCat.toUpperCase();

        let row = rowsByMajCat.get(key);
        if (!row) {
          row = {
            div: null,
            subDiv: null,
            majCat,
            threadCost: null,
            basicTrimsCost: null,
            components: {},
          };
          rowsByMajCat.set(key, row);
        }
        row.div = row.div ?? str(ws, layout.divCol as any, rowNo);
        row.subDiv = row.subDiv ?? str(ws, layout.subDivCol as any, rowNo);

        for (const c of layout.components) {
          const qty = num(ws, c.startCol, rowNo);
          const rate = num(ws, baShiftCol(c.startCol, 1), rowNo);
          let value = num(ws, baShiftCol(c.startCol, 2), rowNo);
          if (qty === null && rate === null && value === null) continue;
          // VALUE is a formula in the workbook; a file saved by a tool that
          // doesn't evaluate formulas arrives with it empty, so recompute.
          if (value === null && qty !== null && rate !== null) value = baNum(qty * rate);
          row.components[c.key] = { qty, rate, value };
        }

        if (layout.threadCol) row.threadCost = num(ws, layout.threadCol as any, rowNo) ?? row.threadCost;
        if (layout.basicTrimsCol) row.basicTrimsCost = num(ws, layout.basicTrimsCol as any, rowNo) ?? row.basicTrimsCost;
      }
    };

    const sheetsRead: string[] = [];
    const sheetsIgnored: string[] = [];
    for (const ws of wb.worksheets) {
      const layout = detectLayout(ws);
      if (!layout) { sheetsIgnored.push(ws.name); continue; }
      readSheet(ws, layout);
      sheetsRead.push(`${ws.name} (${layout.kind}, header row ${layout.headerRow}, ${layout.components.length} accessories)`);
    }

    const records = [...rowsByMajCat.values()];
    if (records.length === 0) {
      res.status(400).json({
        success: false,
        error: 'No valid rows found in the Excel file. Expected a sheet with a "MAJ CAT" header cell and '
          + 'accessory group headers (e.g. "POLY BAG") above it. '
          + `Sheets seen: ${wb.worksheets.map((w: any) => w.name).join(', ') || 'none'}.`,
      });
      return;
    }
    console.log(`[BasicAccessories] Parsed sheets: ${sheetsRead.join(' | ')}`
      + (sheetsIgnored.length ? ` — ignored: ${sheetsIgnored.join(', ')}` : ''));

    // Totals are derived, never read from the sheet's own TOTAL column — the
    // uploaded file's formulas may not have been evaluated by whatever wrote it.
    const sumOf = (row: BasicAccessoryRow, specs: BasicAccessorySpec[]): number | null => {
      const values = specs
        .map((s) => row.components[s.key]?.value)
        .filter((v): v is number => typeof v === 'number');
      return values.length > 0 ? Number(values.reduce((a, b) => a + b, 0).toFixed(4)) : null;
    };

    const now = new Date();
    const CHUNK = 200;
    for (let i = 0; i < records.length; i += CHUNK) {
      const batch = records.slice(i, i + CHUNK);
      const values = batch.map((r) => Prisma.sql`(
        ${r.majCat}, ${r.div}, ${r.subDiv},
        ${sumOf(r, BA_TRIM_COMPONENTS)}, ${sumOf(r, BA_PACKAGING_COMPONENTS)},
        ${r.threadCost}, ${r.basicTrimsCost}, ${now}, ${now}
      )`);
      await prisma.$executeRaw`
        INSERT INTO basic_trim_cost_master
          (maj_cat, div, sub_div, trims_total, packaging_total, thread_cost, basic_trims_cost, created_at, updated_at)
        VALUES ${Prisma.join(values)}
        ON CONFLICT (maj_cat) DO UPDATE SET
          div              = EXCLUDED.div,
          sub_div          = EXCLUDED.sub_div,
          trims_total      = EXCLUDED.trims_total,
          packaging_total  = EXCLUDED.packaging_total,
          thread_cost      = EXCLUDED.thread_cost,
          basic_trims_cost = EXCLUDED.basic_trims_cost,
          updated_at       = EXCLUDED.updated_at
      `;
    }

    const ids = new Map(
      (await prisma.basicTrimCostMaster.findMany({
        where: { majCat: { in: records.map((r) => r.majCat) } },
        select: { id: true, majCat: true },
      })).map((m) => [m.majCat, m.id]),
    );

    const componentRows = records.flatMap((r) => {
      const masterId = ids.get(r.majCat);
      if (masterId === undefined) return [];
      const of = (specs: BasicAccessorySpec[], kind: 'TRIM' | 'PACKAGING') =>
        specs
          .filter((s) => r.components[s.key])
          .map((s) => ({ masterId, kind, component: s.key, ...r.components[s.key] }));
      return [...of(BA_TRIM_COMPONENTS, 'TRIM'), ...of(BA_PACKAGING_COMPONENTS, 'PACKAGING')];
    });

    const masterIds = [...ids.values()];
    for (let i = 0; i < masterIds.length; i += CHUNK) {
      await prisma.basicTrimCostComponent.deleteMany({
        where: { masterId: { in: masterIds.slice(i, i + CHUNK) } },
      });
    }
    for (let i = 0; i < componentRows.length; i += 1000) {
      await prisma.basicTrimCostComponent.createMany({ data: componentRows.slice(i, i + 1000) });
    }

    const [total, components] = await Promise.all([
      prisma.basicTrimCostMaster.count(),
      prisma.basicTrimCostComponent.count(),
    ]);

    console.log(`[BasicAccessories] Upserted ${records.length} major categories, ${componentRows.length} component rows`);

    res.json({
      success: true,
      message: `Basic Accessories updated: ${records.length} major categories, ${componentRows.length} accessory rows${skipped > 0 ? `, ${skipped} rows skipped` : ''}.`,
      data: {
        total,
        categories: total,
        components,
        updated: records.length,
        skipped,
        lastUpdated: now.toISOString(),
      },
    });
  } catch (error: any) {
    console.error('[BasicAccessories] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// CMP COST MASTER (rough_cmp_cost_master)
//
// Rough CMP cost per major category, from the "SAM MASTER.xlsx" workbook's
// Sheet5 pivot ("Average of TOTAL CMP COST": DIV, SUB_DIV, MAJ_CAT, Total).
// Template / Download Data / Upload all speak that same four-column layout,
// so a file downloaded here can be edited and uploaded straight back.
//
// Consumed by ApproverController.getRoughCmpCost to auto-fill a Body Article's
// CMP Cost (and default its Costing Type to "Rough") on the New Article page
// the first time a pending article with that major category is opened, as
// long as cmpCost is still unset. Upload upserts by (DIV, SUB DIV, MAJ CAT) —
// the same combination the table's own unique index is on — so a partial
// workbook only touches the rows it contains.
// ═══════════════════════════════════════════════════════

const CMP_HEADER_ROW = 2;
const CMP_FIRST_DATA_ROW = 3;
const CMP_SHEET_NAME = 'CMP COST';

type CmpCostRow = {
  div: string | null;
  subDiv: string | null;
  majCat: string;
  cuttingSam: number | null;
  cuttingVal: number | null;
  stitchingSam: number | null;
  stitchingVal: number | null;
  ironingSam: number | null;
  ironingVal: number | null;
  finishingSam: number | null;
  finishingVal: number | null;
  cmpCost: number | null;
};

/**
 * Writes the sheet — used for both the blank template (a single example row)
 * and the full data export, which differ only in `rows`.
 */
function buildCmpCostMasterSheet(wb: any, rows: CmpCostRow[]): void {
  const ws = wb.addWorksheet(CMP_SHEET_NAME);

  const blue = (cell: any) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
    cell.alignment = { horizontal: 'center' };
  };

  // Row 1 — title matching the source pivot layout.
  const titleRow = ws.addRow(['Average of TOTAL CMP COST']);
  blue(titleRow.getCell(1));

  // Row 2 — headers.
  const headerRow = ws.addRow([
    'DIV', 'SUB_DIV', 'MAJ_CAT',
    'CUTTING SAM', 'CUTTING VAL',
    'STITCHING SAM', 'STITCHING VAL',
    'IRONING SAM', 'IRONING VAL',
    'FINISHING SAM', 'FINISHING VAL',
    'CMP COST',
  ]);
  headerRow.eachCell((cell: any) => blue(cell));

  // Data rows.
  for (const r of rows) {
    ws.addRow([
      r.div ?? '', r.subDiv ?? '', r.majCat,
      r.cuttingSam ?? '', r.cuttingVal ?? '',
      r.stitchingSam ?? '', r.stitchingVal ?? '',
      r.ironingSam ?? '', r.ironingVal ?? '',
      r.finishingSam ?? '', r.finishingVal ?? '',
      r.cmpCost ?? '',
    ]);
  }

  const noteRowNo = CMP_FIRST_DATA_ROW + rows.length + 1;
  const noteRow = ws.getRow(noteRowNo);
  noteRow.getCell(1).value =
    'MANDATORY: figures are AVERAGE CMP costs by major category — have your costing team verify before relying on these for a specific article.';
  noteRow.getCell(1).font = { bold: true, size: 10, color: { argb: 'FF9C0006' } };
  noteRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };
  ws.mergeCells(`A${noteRowNo}:L${noteRowNo}`);
  const note2Row = ws.getRow(noteRowNo + 1);
  note2Row.getCell(1).value =
    'Rows are matched by DIV + SUB_DIV + MAJ_CAT together — the same major category under a different sub-division is a separate row, not a duplicate.';
  note2Row.getCell(1).font = { italic: true, size: 10 };
  ws.mergeCells(`A${noteRowNo + 1}:L${noteRowNo + 1}`);

  ws.columns = [
    { width: 14 }, { width: 16 }, { width: 26 },
    { width: 14 }, { width: 14 },
    { width: 16 }, { width: 14 },
    { width: 14 }, { width: 14 },
    { width: 16 }, { width: 16 },
    { width: 14 },
  ];
  ws.views = [{ state: 'frozen', xSplit: 0, ySplit: CMP_HEADER_ROW }];
}

function buildCmpCostMasterWorkbook(rows: CmpCostRow[]): any {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  buildCmpCostMasterSheet(wb, rows);
  return wb;
}

/** GET /admin/cmp-cost-master/status */
export const getCmpCostMasterStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; categories: bigint; last_updated: Date | null }[]>`
      SELECT COUNT(*)::bigint AS total,
             COUNT(DISTINCT maj_cat)::bigint AS categories,
             MAX(updated_at) AS last_updated
      FROM rough_cmp_cost_master
    `;
    const r = rows[0] ?? { total: 0n, categories: 0n, last_updated: null };
    res.json({
      success: true,
      data: {
        total: Number(r.total),
        categories: Number(r.categories),
        lastUpdated: r.last_updated ? r.last_updated.toISOString() : null,
      },
    });
  } catch (error: any) {
    console.error('[CmpCostMaster] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /admin/cmp-cost-master/template
 * The workbook's own layout with a single example major category filled in —
 * overwrite the example, add your rows under it, upload.
 */
export const downloadCmpCostMasterTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const example: CmpCostRow = {
      div: 'KIDS', subDiv: 'IB', majCat: 'IB_BERMUDA',
      cuttingSam: 2.5, cuttingVal: 3.75,
      stitchingSam: 18.0, stitchingVal: 27.0,
      ironingSam: 1.2, ironingVal: 1.8,
      finishingSam: 0.8, finishingVal: 1.2,
      cmpCost: 46.73,
    };
    const wb = buildCmpCostMasterWorkbook([example]);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="CMP_COST_MASTER_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[CmpCostMaster] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** GET /admin/cmp-cost-master/export — every stored row, same layout. */
export const exportCmpCostMaster = async (_req: Request, res: Response): Promise<void> => {
  try {
    const masters = await prisma.roughCmpCostMaster.findMany({
      orderBy: [{ div: 'asc' }, { subDiv: 'asc' }, { majCat: 'asc' }],
    });
    const rows: CmpCostRow[] = masters.map((m) => ({
      div: m.div,
      subDiv: m.subDiv,
      majCat: m.majCat,
      cuttingSam: m.cuttingSam === null ? null : Number(m.cuttingSam),
      cuttingVal: m.cuttingVal === null ? null : Number(m.cuttingVal),
      stitchingSam: m.stitchingSam === null ? null : Number(m.stitchingSam),
      stitchingVal: m.stitchingVal === null ? null : Number(m.stitchingVal),
      ironingSam: m.ironingSam === null ? null : Number(m.ironingSam),
      ironingVal: m.ironingVal === null ? null : Number(m.ironingVal),
      finishingSam: m.finishingSam === null ? null : Number(m.finishingSam),
      finishingVal: m.finishingVal === null ? null : Number(m.finishingVal),
      cmpCost: m.cmpCost === null ? null : Number(m.cmpCost),
    }));
    const wb = buildCmpCostMasterWorkbook(rows);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="CMP_COST_MASTER_EXPORT.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[CmpCostMaster] Export error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /admin/cmp-cost-master/upload
 * Bulk update from the workbook. Upserts by DIV + SUB DIV + MAJ CAT (the
 * table's own unique index) — rows for a combination absent from the file are
 * left untouched.
 */
export const uploadCmpCostMaster = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.getWorksheet(CMP_SHEET_NAME) ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }

    const cellStr = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'richText' in v) return (v as any).richText.map((t: any) => t.text).join('').trim();
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };

    // Auto-detect the header row (first row with DIV and MAJ CAT columns) —
    // same approach as Segment Master, so a re-arranged/re-titled workbook
    // (or one pasted straight from Excel's pivot-table UI) still uploads.
    let headerRowNo = CMP_HEADER_ROW;
    for (let r = 1; r <= Math.min(6, ws.rowCount); r++) {
      const row = ws.getRow(r);
      const line = [1, 2, 3, 4].map((c) => cellStr(row, c).toUpperCase()).join(' ');
      if (line.includes('DIV') && (line.includes('MAJ') || line.includes('CAT'))) {
        headerRowNo = r;
        break;
      }
    }

    let cDiv = 1, cSubDiv = 2, cMajCat = 3;
    let cCuttingSam = 4, cCuttingVal = 5, cStitchingSam = 6, cStitchingVal = 7;
    let cIroningSam = 8, cIroningVal = 9, cFinishingSam = 10, cFinishingVal = 11, cCost = 12;
    const hdr = ws.getRow(headerRowNo);
    for (let c = 1; c <= 14; c++) {
      const h = cellStr(hdr, c).toUpperCase().replace(/[-_ ]/g, '');
      if (h === 'DIV' || h === 'DIVISION') cDiv = c;
      else if (h.includes('SUBDIV')) cSubDiv = c;
      else if (h.includes('MAJCAT') || h === 'MC') cMajCat = c;
      else if (h === 'CUTTINGSAM') cCuttingSam = c;
      else if (h === 'CUTTINGVAL') cCuttingVal = c;
      else if (h === 'STITCHINGSAM') cStitchingSam = c;
      else if (h === 'STITCHINGVAL') cStitchingVal = c;
      else if (h === 'IRONINGSAM') cIroningSam = c;
      else if (h === 'IRONINGVAL') cIroningVal = c;
      else if (h === 'FINISHINGSAM') cFinishingSam = c;
      else if (h === 'FINISHINGVAL') cFinishingVal = c;
      else if (h === 'TOTAL' || h.includes('CMPCOST') || h === 'CMP') cCost = c;
    }

    const numOf = (v: unknown): number | null => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? Number(n.toFixed(4)) : null;
    };

    const cellNum = (row: any, c: number): number | null => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      return numOf(v);
    };

    const rowsByKey = new Map<string, CmpCostRow>();
    let skipped = 0;

    for (let r = headerRowNo + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const majCat = cellStr(row, cMajCat);
      // Below the data the workbook may carry legend/instruction lines merged
      // across the full width — a real major category is a single code, never
      // a sentence, and never part of a merged range.
      if (!majCat || row.getCell(cMajCat).isMerged || /\s/.test(majCat) || majCat.length > 100) {
        skipped++;
        continue;
      }

      const div = cellStr(row, cDiv) || null;
      const subDiv = cellStr(row, cSubDiv) || null;
      const cmpCost = cellNum(row, cCost);

      const key = `${(div ?? '').toUpperCase()}|${(subDiv ?? '').toUpperCase()}|${majCat.toUpperCase()}`;
      rowsByKey.set(key, {
        div, subDiv, majCat,
        cuttingSam: cellNum(row, cCuttingSam),
        cuttingVal: cellNum(row, cCuttingVal),
        stitchingSam: cellNum(row, cStitchingSam),
        stitchingVal: cellNum(row, cStitchingVal),
        ironingSam: cellNum(row, cIroningSam),
        ironingVal: cellNum(row, cIroningVal),
        finishingSam: cellNum(row, cFinishingSam),
        finishingVal: cellNum(row, cFinishingVal),
        cmpCost,
      });
    }

    const records = [...rowsByKey.values()];
    if (records.length === 0) {
      res.status(400).json({ success: false, error: 'No valid rows found in the Excel file.' });
      return;
    }

    const now = new Date();
    const CHUNK = 200;
    for (let i = 0; i < records.length; i += CHUNK) {
      const batch = records.slice(i, i + CHUNK);
      const values = batch.map((r) => Prisma.sql`(
        ${r.majCat}, ${r.div}, ${r.subDiv},
        ${r.cuttingSam}, ${r.cuttingVal},
        ${r.stitchingSam}, ${r.stitchingVal},
        ${r.ironingSam}, ${r.ironingVal},
        ${r.finishingSam}, ${r.finishingVal},
        ${r.cmpCost}, ${now}, ${now}
      )`);
      await prisma.$executeRaw`
        INSERT INTO rough_cmp_cost_master (
          maj_cat, div, sub_div,
          cutting_sam, cutting_val,
          stitching_sam, stitching_val,
          ironing_sam, ironing_val,
          finishing_sam, finishing_val,
          cmp_cost, created_at, updated_at
        )
        VALUES ${Prisma.join(values)}
        ON CONFLICT (div, sub_div, maj_cat) DO UPDATE SET
          cutting_sam   = EXCLUDED.cutting_sam,
          cutting_val   = EXCLUDED.cutting_val,
          stitching_sam = EXCLUDED.stitching_sam,
          stitching_val = EXCLUDED.stitching_val,
          ironing_sam   = EXCLUDED.ironing_sam,
          ironing_val   = EXCLUDED.ironing_val,
          finishing_sam = EXCLUDED.finishing_sam,
          finishing_val = EXCLUDED.finishing_val,
          cmp_cost      = EXCLUDED.cmp_cost,
          updated_at    = EXCLUDED.updated_at
      `;
    }

    const total = await prisma.roughCmpCostMaster.count();
    const [catRow] = await prisma.$queryRaw<[{ categories: bigint }]>`
      SELECT COUNT(DISTINCT maj_cat)::bigint AS categories FROM rough_cmp_cost_master
    `;
    const categories = Number(catRow.categories);

    console.log(`[CmpCostMaster] Upserted ${records.length} rows (${skipped} skipped)`);

    res.json({
      success: true,
      message: `CMP Cost Master updated: ${records.length} rows${skipped > 0 ? `, ${skipped} rows skipped` : ''}.`,
      data: {
        total,
        categories,
        skipped,
        lastUpdated: now.toISOString(),
      },
    });
  } catch (error: any) {
    console.error('[CmpCostMaster] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// BASIC TRIM MASTER (basic_trim_master)
//
// BT-1 trim costs per SAP attribute name and type.
// Template / Download Data / Upload all speak the same four-column layout
// (ATTRIBUTE_NAME, TYPE, BT-1, BT-2), so a file downloaded here can be
// edited and uploaded straight back. The source Excel ("BASIC TRIMS 2 TYPE
// COSTING") only provides BT-1; BT-2 is nullable and defaults to null.
// Upload upserts by (attribute_name, type).
// ═══════════════════════════════════════════════════════

const BTM_SHEET_NAME = 'BASIC TRIM MASTER';

type BasicTrimRow = { attributeName: string; type: string; bt1: number | null; bt2: number | null };

function buildBasicTrimMasterSheet(wb: any, rows: BasicTrimRow[]): void {
  const ws = wb.addWorksheet(BTM_SHEET_NAME);

  const blue = (cell: any) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
    cell.alignment = { horizontal: 'center' };
  };

  const headerRow = ws.addRow(['ATTRIBUTE_NAME', 'TYPE', 'BT-1', 'BT-2']);
  headerRow.eachCell((cell: any) => blue(cell));

  for (const r of rows) {
    ws.addRow([r.attributeName, r.type, r.bt1 ?? '', r.bt2 ?? '']);
  }

  ws.columns = [{ width: 26 }, { width: 28 }, { width: 14 }, { width: 14 }];
  ws.views = [{ state: 'frozen', xSplit: 0, ySplit: 1 }];
}

function buildBasicTrimMasterWorkbook(rows: BasicTrimRow[]): any {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  buildBasicTrimMasterSheet(wb, rows);
  return wb;
}

/** GET /admin/basic-trim-master/status */
export const getBasicTrimMasterStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; attributes: bigint; last_updated: Date | null }[]>`
      SELECT COUNT(*)::bigint AS total,
             COUNT(DISTINCT attribute_name)::bigint AS attributes,
             MAX(updated_at) AS last_updated
      FROM basic_trim_master
    `;
    const r = rows[0] ?? { total: 0n, attributes: 0n, last_updated: null };
    res.json({
      success: true,
      data: {
        total: Number(r.total),
        attributes: Number(r.attributes),
        lastUpdated: r.last_updated ? r.last_updated.toISOString() : null,
      },
    });
  } catch (error: any) {
    console.error('[BasicTrimMaster] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** GET /admin/basic-trim-master/template */
export const downloadBasicTrimMasterTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const example: BasicTrimRow = { attributeName: 'M_BTN_TYPE', type: 'DYE_CAST_BTN', bt1: 2.5, bt2: null };
    const wb = buildBasicTrimMasterWorkbook([example]);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="BASIC_TRIM_MASTER_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[BasicTrimMaster] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** GET /admin/basic-trim-master/export — every stored row, same layout. */
export const exportBasicTrimMaster = async (_req: Request, res: Response): Promise<void> => {
  try {
    const masters = await prisma.basicTrimMaster.findMany({
      orderBy: [{ attributeName: 'asc' }, { type: 'asc' }],
    });
    const rows: BasicTrimRow[] = masters.map((m) => ({
      attributeName: m.attributeName,
      type: m.type,
      bt1: m.bt1 === null ? null : Number(m.bt1),
      bt2: m.bt2 === null ? null : Number(m.bt2),
    }));
    const wb = buildBasicTrimMasterWorkbook(rows);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="BASIC_TRIM_MASTER_EXPORT.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[BasicTrimMaster] Export error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /admin/basic-trim-master/upload
 * Upserts by (attribute_name, type).
 * Source Excel has headers in row 3, col 1 empty, data from row 4.
 */
export const uploadBasicTrimMaster = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.getWorksheet(BTM_SHEET_NAME) ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }

    const cellStr = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'richText' in v) return (v as any).richText.map((t: any) => t.text).join('').trim();
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };

    const numOf = (v: unknown): number | null => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? Number(n.toFixed(4)) : null;
    };

    const cellNum = (row: any, c: number): number | null => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      return numOf(v);
    };

    // Auto-detect header row — looks for ATTRIBUTE and TYPE in first 5 rows
    let headerRowNo = 1;
    for (let r = 1; r <= Math.min(5, ws.rowCount); r++) {
      const row = ws.getRow(r);
      const line = [1, 2, 3, 4, 5].map((c) => cellStr(row, c).toUpperCase()).join(' ');
      if ((line.includes('ATTRIBUTE') || line.includes('ATTR')) && line.includes('TYPE')) {
        headerRowNo = r;
        break;
      }
    }

    // Default column indices match the source Excel layout (col 1 empty)
    let cAttr = 2, cType = 3, cBt1 = 4, cBt2 = 5;
    const hdr = ws.getRow(headerRowNo);
    for (let c = 1; c <= 8; c++) {
      const h = cellStr(hdr, c).toUpperCase().replace(/[-_ ]/g, '');
      if (h.includes('ATTRIBUTE') || h === 'ATTR' || h === 'ATTRNAME') cAttr = c;
      else if (h === 'TYPE') cType = c;
      else if (h === 'BT1') cBt1 = c;
      else if (h === 'BT2') cBt2 = c;
    }

    const rowsByKey = new Map<string, BasicTrimRow>();
    let skipped = 0;

    for (let r = headerRowNo + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const attributeName = cellStr(row, cAttr);
      const type = cellStr(row, cType);
      if (!attributeName || !type || attributeName === '-' || type === '-') {
        skipped++;
        continue;
      }
      const key = `${attributeName.toUpperCase()}|${type.toUpperCase()}`;
      rowsByKey.set(key, { attributeName, type, bt1: cellNum(row, cBt1), bt2: cellNum(row, cBt2) });
    }

    const records = [...rowsByKey.values()];
    if (records.length === 0) {
      res.status(400).json({ success: false, error: 'No valid rows found in the Excel file.' });
      return;
    }

    const now = new Date();
    const CHUNK = 200;
    for (let i = 0; i < records.length; i += CHUNK) {
      const batch = records.slice(i, i + CHUNK);
      const values = batch.map((r) => Prisma.sql`(${r.attributeName}, ${r.type}, ${r.bt1}, ${r.bt2}, ${now}, ${now})`);
      await prisma.$executeRaw`
        INSERT INTO basic_trim_master (attribute_name, type, bt_1, bt_2, created_at, updated_at)
        VALUES ${Prisma.join(values)}
        ON CONFLICT (attribute_name, type) DO UPDATE SET
          bt_1       = EXCLUDED.bt_1,
          bt_2       = EXCLUDED.bt_2,
          updated_at = EXCLUDED.updated_at
      `;
    }

    const total = await prisma.basicTrimMaster.count();
    const [attrRow] = await prisma.$queryRaw<[{ attributes: bigint }]>`
      SELECT COUNT(DISTINCT attribute_name)::bigint AS attributes FROM basic_trim_master
    `;
    const attributes = Number(attrRow.attributes);

    console.log(`[BasicTrimMaster] Upserted ${records.length} rows (${skipped} skipped)`);

    res.json({
      success: true,
      message: `Basic Trim Master updated: ${records.length} rows${skipped > 0 ? `, ${skipped} rows skipped` : ''}.`,
      data: { total, attributes, skipped, lastUpdated: now.toISOString() },
    });
  } catch (error: any) {
    console.error('[BasicTrimMaster] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// FABRIC ARTICLE DATA (fabric_article_data)
// ═══════════════════════════════════════════════════════

/**
 * GET /api/admin/fabric-article-data/status
 */
export const getFabricArticleDataStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; synced: bigint; pending: bigint }[]>`
      SELECT COUNT(*)::bigint                                                          AS total,
             COUNT(*) FILTER (WHERE UPPER(TRIM(sap_sync_status)) = 'SYNCED')::bigint  AS synced,
             COUNT(*) FILTER (WHERE UPPER(TRIM(approval_status)) = 'PENDING')::bigint AS pending
      FROM fabric_article_data
    `;
    const r = rows[0] ?? { total: 0n, synced: 0n, pending: 0n };
    res.json({
      success: true,
      data: { total: Number(r.total), synced: Number(r.synced), pending: Number(r.pending) },
    });
  } catch (error: any) {
    console.error('[FabricArticleData] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Fabric Article Data uploader columns — the "Final Report Sequencing" format
 * (same order as the Fabric Article Excel download). Row 3 marks mandatory
 * columns with "mand", headers in row 4, data from row 5.
 *   key   → fabric_article_data column
 *   grid  → characteristic in fabric_maj_cat_grid_values the value must exist in
 */
const FAD_UPLOAD_COLUMNS: Array<{
  header: string; key: string; mand?: boolean; numeric?: boolean; grid?: string;
}> = [
  { header: 'Division',                   key: 'division' },
  { header: 'Sub Division',               key: 'sub_division' },
  { header: 'Major Category',             key: 'major_category', mand: true },
  { header: 'Fabric Article Number',      key: 'fabric_article_number', mand: true },
  { header: 'Fabric Article Description', key: 'fabric_article_description', mand: true },
  { header: 'MC Description',             key: 'mc_description' },
  { header: 'Vendor Name',                key: 'vendor_name', mand: true },
  { header: 'Vendor Code',                key: 'vendor_code', mand: true },
  { header: 'Design Number',              key: 'design_number', mand: true },
  { header: 'segment',                    key: 'segment', mand: true },
  { header: 'Status',                     key: 'approval_status' },
  { header: 'M_FAB_DIV',                  key: 'm_fab_div', mand: true, grid: 'M_FAB_DIV' },
  { header: 'M_YARN',                     key: 'm_yarn', mand: true, grid: 'M_YARN' },
  { header: 'M_FAB_MAIN_MVGR_1',          key: 'm_fab_main_mvgr_1', mand: true, grid: 'FAB_MAIN_MVGR_1' },
  { header: 'M_FAB_MAIN_MVGR_2',          key: 'm_fab_main_mvgr_2', mand: true, grid: 'FAB_MAIN_MVGR_2' },
  { header: 'M_CONSTRUCTION',             key: 'm_construction', grid: 'M_CONSTRUCTION' },
  { header: 'M_OUNZ',                     key: 'm_ounz', grid: 'M_OUNZ' },
  { header: 'M_WIDTH',                    key: 'm_width', mand: true, grid: 'M_WIDTH' },
  { header: 'M_WEAVE_02',                 key: 'm_weave_02', grid: 'WEAVE_02' },
  { header: 'M_COUNT',                    key: 'm_count', grid: 'M_COUNT' },
  { header: 'M_WEAVE_01',                 key: 'm_weave_01', mand: true, grid: 'WEAVE_01' },
  { header: 'M_COMPOSITION',              key: 'm_composition', grid: 'M_COMPOSITION' },
  { header: 'M_FINISH',                   key: 'm_finish', grid: 'M_FINISH' },
  { header: 'M_GSM',                      key: 'm_gsm', mand: true, grid: 'M_GSM' },
  { header: 'M_LYCRA',                    key: 'm_lycra', mand: true, grid: 'M_LYCRA' },
  { header: 'Fabric Rate',                key: 'fabric_rate', mand: true, numeric: true },
  { header: 'V2 Fabric Rate',             key: 'v2_fabric_rate', numeric: true },
  { header: 'Value Add Cost',             key: 'value_add_cost', numeric: true },
  { header: 'Article Fashion Type',       key: 'article_fashion_type', mand: true },
];

// Row values keyed by template header (for the not-uploaded error Excel).
const fadHeaderValues = (raw: Record<string, string>): Record<string, string> =>
  Object.fromEntries(FAD_UPLOAD_COLUMNS.map((c) => [c.header, raw[c.key] ?? '']));

// "FAB-MAIN-MVGR-2", "FAB_MAIN_MVGR-1", "WEAVE 02", "M_WEAVE_02" → comparable keys.
const fadNormHeader = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/**
 * GET /api/admin/fabric-article-data/template
 * Blank template in the upload format: title row 1, "mand" markers row 3,
 * headers row 4, one sample row 5.
 */
export const downloadFabricArticleDataTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('FABRIC ARTICLE DATA');

    ws.getCell('A1').value = 'Final Report Sequencing';
    ws.getCell('A1').font = { bold: true, size: 13 };
    ws.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
    ws.getCell('C1').value = 'Rows with a blank "mand" column or a value not in Fabric Grid Values are not uploaded. An existing UPLOADER Fabric Article Number is updated.';
    ws.getCell('C1').font = { italic: true, size: 10 };

    FAD_UPLOAD_COLUMNS.forEach((c, i) => {
      if (!c.mand) return;
      const cell = ws.getRow(3).getCell(i + 1);
      cell.value = 'mand';
      cell.font = { bold: true, color: { argb: 'FFC00000' } };
      cell.alignment = { horizontal: 'center' };
    });

    const headerRow = ws.getRow(4);
    FAD_UPLOAD_COLUMNS.forEach((c, i) => {
      const cell = headerRow.getCell(i + 1);
      cell.value = c.header;
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c.mand ? 'FF1E293B' : 'FF64748B' } };
      cell.alignment = { horizontal: 'center' };
    });

    const sample: Record<string, string | number> = {
      division: 'Woven', sub_division: 'W_P', major_category: 'W_P_DBY',
      fabric_article_number: '2111082825', fabric_article_description: 'W-P-DBY-N_LYC-SLD-58"-100%_P',
      mc_description: 'W_P_DBY', vendor_name: 'KHAZANA SYNTEX', vendor_code: '0000700253',
      design_number: 'NS MESH', segment: 'V', approval_status: 'APPROVED',
      m_fab_div: 'W', m_yarn: 'P', m_fab_main_mvgr_1: 'SLD', m_fab_main_mvgr_2: 'SLD',
      m_width: '58"', m_weave_02: 'STRT', m_weave_01: 'DBY', m_composition: '100%_P',
      m_gsm: '100-120', m_lycra: 'N_LYC', fabric_rate: 110, article_fashion_type: 'C',
    };
    const sampleRow = ws.getRow(5);
    FAD_UPLOAD_COLUMNS.forEach((c, i) => { if (sample[c.key] != null) sampleRow.getCell(i + 1).value = sample[c.key]; });

    ws.columns = FAD_UPLOAD_COLUMNS.map(() => ({ width: 20 }));
    ws.views = [{ state: 'frozen', ySplit: 4 }];

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="FABRIC_ARTICLE_DATA_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[FabricArticleData] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/fabric-article-data/upload
 * Reads the template format (header row found by name in the first 10 rows,
 * data below it). A row is uploaded only when every mandatory column is
 * filled, numbers are numbers, every M_ value exists in Fabric Grid Values,
 * and its Fabric Article Number isn't used by a non-UPLOADER row. Uploaded
 * rows are fabric_article_type = 'UPLOADER': a number that already exists as
 * UPLOADER is updated (blank optional cells keep the old value), otherwise a
 * new row is inserted. Rows that fail come back with their reasons.
 */
export const uploadFabricArticleData = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.getWorksheet('FABRIC ARTICLE DATA') ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }

    const cellText = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'richText' in v) v = (v as any).richText.map((t: any) => t.text).join('');
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };

    // Header row = the first row (of 10) with a "Fabric Article Number" cell.
    const wanted = new Map(FAD_UPLOAD_COLUMNS.map((c) => [fadNormHeader(c.header), c]));
    let headerRowNo = 0;
    const colIndex = new Map<string, number>(); // column key → 1-based Excel column
    for (let r = 1; r <= Math.min(10, ws.rowCount) && !headerRowNo; r++) {
      const row = ws.getRow(r);
      const found = new Map<string, number>();
      for (let c = 1; c <= Math.max(row.cellCount, FAD_UPLOAD_COLUMNS.length); c++) {
        const col = wanted.get(fadNormHeader(cellText(row, c)));
        if (col && !found.has(col.key)) found.set(col.key, c);
      }
      if (found.has('fabric_article_number')) {
        headerRowNo = r;
        found.forEach((v, k) => colIndex.set(k, v));
      }
    }
    if (!headerRowNo) {
      res.status(400).json({ success: false, error: 'Header row not found: no "Fabric Article Number" column in the first 10 rows. Use the Template.' });
      return;
    }
    const missingCols = FAD_UPLOAD_COLUMNS.filter((c) => c.mand && !colIndex.has(c.key)).map((c) => c.header);
    if (missingCols.length) {
      res.status(400).json({ success: false, error: `Mandatory column(s) missing from the sheet: ${missingCols.join(', ')}` });
      return;
    }

    // Valid grid codes per characteristic (case-insensitive).
    const gridRows = await prisma.fabricMajCatGridValue.findMany({ select: { characteristic: true, code: true } });
    const grid = new Map<string, Set<string>>();
    const gridExamples = new Map<string, string[]>(); // a few real codes, shown in the error text
    for (const g of gridRows) {
      const k = fadNormHeader(g.characteristic);
      if (!grid.has(k)) { grid.set(k, new Set()); gridExamples.set(k, []); }
      grid.get(k)!.add(g.code.trim().toUpperCase());
      const ex = gridExamples.get(k)!;
      if (ex.length < 5 && g.code.trim() && g.code.trim() !== '-') ex.push(g.code.trim());
    }

    type Parsed = { rowNo: number; values: Record<string, string | number | null> };
    const valid: Parsed[] = [];
    // Not-uploaded rows: plain-language reasons, the columns to fix (red in the
    // error Excel) and the row's original values (so the error file can be fixed
    // and uploaded again).
    const rejected: Array<{
      row: number; fabricArticleNumber: string; reasons: string[];
      badColumns: string[]; values: Record<string, string>;
    }> = [];
    const rawByRow = new Map<number, Record<string, string>>();
    let blankRows = 0;
    const seenInFile = new Map<string, number>();

    for (let r = headerRowNo + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const raw: Record<string, string> = {};
      for (const c of FAD_UPLOAD_COLUMNS) raw[c.key] = colIndex.has(c.key) ? cellText(row, colIndex.get(c.key)!) : '';
      if (Object.values(raw).every((v) => v === '')) { blankRows++; continue; }

      rawByRow.set(r, raw);
      const reasons: string[] = [];
      const badColumns: string[] = [];
      const values: Record<string, string | number | null> = {};
      const blanks: string[] = [];
      for (const c of FAD_UPLOAD_COLUMNS) {
        const v = raw[c.key];
        values[c.key] = null;
        if (!v) {
          if (c.mand) { blanks.push(c.header); badColumns.push(c.header); }
          continue;
        }
        if (c.numeric) {
          const num = Number(v.replace(/,/g, ''));
          if (!Number.isFinite(num)) {
            reasons.push(`${c.header} must be a number (you entered "${v}").`);
            badColumns.push(c.header);
          } else values[c.key] = num;
          continue;
        }
        if (c.grid) {
          const codes = grid.get(c.grid);
          if (codes && codes.size > 0 && !codes.has(v.toUpperCase())) {
            const ex = gridExamples.get(c.grid) ?? [];
            reasons.push(`${c.header} "${v}" is not a valid value. Use a value from Fabric Grid Values${ex.length ? ` (e.g. ${ex.join(', ')})` : ''}.`);
            badColumns.push(c.header);
            continue;
          }
        }
        values[c.key] = v;
      }
      if (blanks.length) reasons.unshift(`Fill in: ${blanks.join(', ')}.`);

      const status = String(values.approval_status ?? '').toUpperCase() || 'APPROVED';
      if (!['APPROVED', 'PENDING', 'REJECTED'].includes(status)) {
        reasons.push(`Status must be APPROVED, PENDING or REJECTED (you entered "${values.approval_status}").`);
        badColumns.push('Status');
      }
      values.approval_status = status;

      const fabNo = raw.fabric_article_number;
      if (fabNo) {
        const first = seenInFile.get(fabNo);
        if (first) {
          reasons.push(`This Fabric Article Number is also on row ${first} of the file. Keep it only once.`);
          badColumns.push('Fabric Article Number');
        } else seenInFile.set(fabNo, r);
      }

      if (reasons.length) {
        rejected.push({ row: r, fabricArticleNumber: fabNo, reasons, badColumns, values: fadHeaderValues(raw) });
      } else valid.push({ rowNo: r, values });
    }

    // Existing rows with these numbers: UPLOADER → update; any other type → not uploaded.
    const nums = valid.map((v) => String(v.values.fabric_article_number));
    const existing = nums.length
      ? await prisma.fabricArticleData.findMany({
          where: { fabricArticleNumber: { in: nums } },
          select: { fabricArticleNumber: true, fabricArticleType: true },
        })
      : [];
    const uploaderNums = new Set<string>();
    const otherType = new Map<string, string>();
    for (const e of existing) {
      if (!e.fabricArticleNumber) continue;
      if (e.fabricArticleType === 'UPLOADER') uploaderNums.add(e.fabricArticleNumber);
      else otherType.set(e.fabricArticleNumber, e.fabricArticleType || 'another type');
    }

    const toInsert: Parsed[] = [];
    const toUpdate: Parsed[] = [];
    for (const v of valid) {
      const no = String(v.values.fabric_article_number);
      if (otherType.has(no)) {
        const type = otherType.get(no);
        const where = type === 'Fabric Article' ? 'a Fabric Article on the Created/New page'
          : type === 'FG' ? 'an FG fabric article' : `a "${type}" row`;
        rejected.push({
          row: v.rowNo, fabricArticleNumber: no,
          reasons: [`This Fabric Article Number already exists as ${where}. It can't be changed from this upload. Remove the row or use a new number.`],
          badColumns: ['Fabric Article Number'],
          values: fadHeaderValues(rawByRow.get(v.rowNo) ?? {}),
        });
      } else if (uploaderNums.has(no)) toUpdate.push(v);
      else toInsert.push(v);
    }
    rejected.sort((a, b) => a.row - b.row);

    const userName = (req as any).user?.name || (req as any).user?.email || null;
    const dataCols = FAD_UPLOAD_COLUMNS.map((c) => c.key);
    const recordType = FAD_UPLOAD_COLUMNS.map((c) => `${c.key} ${c.numeric ? 'numeric' : 'text'}`).join(', ');
    const BATCH = 500;
    // Excel "Fabric Rate" fills both fabric_rate and rate.

    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < toInsert.length; i += BATCH) {
        const batch = toInsert.slice(i, i + BATCH).map((p) => p.values);
        await tx.$executeRawUnsafe(
          `INSERT INTO fabric_article_data (
             id, ${dataCols.join(', ')}, rate,
             fabric_article_type, sap_sync_status, approved_at, user_name, created_at, updated_at
           )
           SELECT gen_random_uuid(), ${dataCols.map((k) => `v.${k}`).join(', ')}, v.fabric_rate,
             'UPLOADER',
             CASE WHEN v.approval_status = 'APPROVED' THEN 'SYNCED' ELSE 'NOT_SYNCED' END,
             CASE WHEN v.approval_status = 'APPROVED' THEN NOW() END,
             $2::text, NOW(), NOW()
           FROM jsonb_to_recordset($1::jsonb) AS v(${recordType})`,
          JSON.stringify(batch), userName,
        );
      }
      const sets = dataCols
        .filter((k) => k !== 'fabric_article_number')
        .map((k) => `${k} = COALESCE(v.${k}, f.${k})`)
        .join(', ');
      for (let i = 0; i < toUpdate.length; i += BATCH) {
        const batch = toUpdate.slice(i, i + BATCH).map((p) => p.values);
        await tx.$executeRawUnsafe(
          `UPDATE fabric_article_data f SET ${sets},
             rate = COALESCE(v.fabric_rate, f.rate),
             approved_at = CASE WHEN v.approval_status = 'APPROVED' THEN COALESCE(f.approved_at, NOW()) ELSE f.approved_at END,
             updated_at = NOW()
           FROM jsonb_to_recordset($1::jsonb) AS v(${recordType})
           WHERE f.fabric_article_type = 'UPLOADER' AND f.fabric_article_number = v.fabric_article_number`,
          JSON.stringify(batch),
        );
      }
    }, { timeout: 5 * 60 * 1000 });

    const inserted = toInsert.length;
    const updated = toUpdate.length;
    console.log(`[FabricArticleData] Upload: ${inserted} inserted, ${updated} updated, ${rejected.length} not uploaded, ${blankRows} blank rows.`);

    res.json({
      success: true,
      message: `Inserted ${inserted}, updated ${updated}, not uploaded ${rejected.length}.`,
      data: {
        uploadedAt: new Date().toISOString(), fileName: req.file.originalname,
        inserted, updated, notUploaded: rejected.length, rejected,
        // Template layout for the error Excel (header order + mandatory flags).
        columns: FAD_UPLOAD_COLUMNS.map((c) => ({ header: c.header, mand: !!c.mand })),
      },
    });
  } catch (error: any) {
    console.error('[FabricArticleData] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Shared cap for both Fabric and Body Article Data bulk-delete requests —
// keeps a single upload/confirm from trying to touch an unbounded number of
// rows in one go.
const MAX_BULK_DELETE_KEYS = 5000;

/**
 * GET /api/admin/fabric-article-data/delete-template
 * A minimal template for bulk-deleting fabric_article_data rows: one column,
 * FABRIC_ARTICLE_NUMBER. Deliberately carries no sample data row (unlike the
 * insert template) — a sample value sitting where the parser expects real
 * data would risk an accidental delete once the file is filled in and
 * re-uploaded as-is.
 */
export const downloadFabricArticleDataDeleteTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('FABRIC ARTICLE DATA DELETE');

    const titleCell = ws.getCell('A1');
    titleCell.value = 'FABRIC ARTICLE DATA — BULK DELETE';
    titleCell.font = { bold: true, size: 13 };
    ws.getRow(1).height = 22;

    ws.addRow([]);

    const headerRow = ws.addRow(['FABRIC_ARTICLE_NUMBER']);
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC62828' } };
      cell.alignment = { horizontal: 'center' };
    });

    const noteRow = ws.addRow([
      '⚠ List one Fabric Article Number per row below (starting Row 5). Matching rows are PERMANENTLY deleted — but only after you confirm in the app. Numbers not found here are skipped, never created.',
    ]);
    noteRow.getCell(1).font = { italic: true, size: 10 };
    noteRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };

    ws.columns = [{ width: 30 }];

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="FABRIC_ARTICLE_DATA_DELETE_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[FabricArticleData] Delete template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/fabric-article-data/bulk-delete/preview
 * Parses an uploaded delete-template Excel (FABRIC_ARTICLE_NUMBER, one per
 * row from row 5) and reports which numbers match existing fabric_article_data
 * rows — nothing is deleted here. The frontend holds on to `matchedArticleNumbers`
 * from the response and sends it back to .../bulk-delete/confirm.
 */
export const previewFabricArticleDataBulkDelete = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.getWorksheet('FABRIC ARTICLE DATA DELETE') ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }

    const cell = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };

    const seen = new Set<string>();
    const articleNumbers: string[] = [];
    for (let r = 5; r <= ws.rowCount; r++) {
      const value = cell(ws.getRow(r), 1);
      if (!value || seen.has(value)) continue;
      seen.add(value);
      articleNumbers.push(value);
    }

    if (articleNumbers.length === 0) {
      res.status(400).json({ success: false, error: 'No Fabric Article Numbers found in the file (expected one per row, starting Row 5).' });
      return;
    }
    if (articleNumbers.length > MAX_BULK_DELETE_KEYS) {
      res.status(400).json({ success: false, error: `Too many rows — max ${MAX_BULK_DELETE_KEYS} article numbers per delete batch.` });
      return;
    }

    const matched = await prisma.fabricArticleData.findMany({
      where: { fabricArticleNumber: { in: articleNumbers } },
      select: { id: true, fabricArticleNumber: true, fabricArticleDescription: true },
    });
    const matchedNumbers = matched.map((m) => m.fabricArticleNumber).filter((v): v is string => !!v);
    const matchedSet = new Set(matchedNumbers);
    const unmatched = articleNumbers.filter((n) => !matchedSet.has(n));

    res.json({
      success: true,
      data: {
        totalRequested: articleNumbers.length,
        matchedCount: matched.length,
        unmatchedCount: unmatched.length,
        matched: matched.slice(0, 200),
        matchedArticleNumbers: matchedNumbers,
        unmatchedSample: unmatched.slice(0, 50),
      },
    });
  } catch (error: any) {
    console.error('[FabricArticleData] Bulk delete preview error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/fabric-article-data/bulk-delete/confirm
 * Body: { articleNumbers: string[] } — normally the `matchedArticleNumbers`
 * list a prior .../bulk-delete/preview call returned. Permanently deletes
 * every fabric_article_data row whose fabric_article_number is in that list.
 */
export const confirmFabricArticleDataBulkDelete = async (req: Request, res: Response): Promise<void> => {
  try {
    const { articleNumbers } = req.body as { articleNumbers?: unknown };
    const keys = Array.isArray(articleNumbers)
      ? [...new Set(articleNumbers.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()))]
      : [];
    if (keys.length === 0) {
      res.status(400).json({ success: false, error: 'articleNumbers must be a non-empty array.' });
      return;
    }
    if (keys.length > MAX_BULK_DELETE_KEYS) {
      res.status(400).json({ success: false, error: `Too many rows — max ${MAX_BULK_DELETE_KEYS} article numbers per delete batch.` });
      return;
    }

    const BATCH = 1000;
    let deletedCount = 0;
    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < keys.length; i += BATCH) {
        const chunk = keys.slice(i, i + BATCH);
        const { count } = await tx.fabricArticleData.deleteMany({ where: { fabricArticleNumber: { in: chunk } } });
        deletedCount += count;
      }
    }, { timeout: 5 * 60 * 1000 });

    console.log(`[FabricArticleData] Bulk delete — ${deletedCount} row(s) deleted for ${keys.length} requested article number(s).`);

    res.json({ success: true, data: { deletedCount } });
  } catch (error: any) {
    console.error('[FabricArticleData] Bulk delete confirm error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Column order for the Fabric Article Data export — the same relevant-data-
// first, workflow/audit-fields-last order as the View Data page's own column
// config (EXPENSE_TABLE_REGISTRY['fabric-article-data']), rather than
// whatever order Postgres happens to report them in. Any column not listed
// here (e.g. one added to the table after this list was last updated) still
// gets exported — `SELECT *` never changes — it's just appended at the end
// instead of silently dropped.
const FABRIC_ARTICLE_DATA_EXPORT_COLUMN_ORDER = [
  'fabric_article_number', 'fabric_article_description', 'fabric_article_type',
  'division', 'sub_division', 'major_category', 'vendor_name', 'vendor_code', 'fabric_rate',
  'm_fab_div', 'm_yarn', 'm_fab_main_mvgr_1', 'm_fab_main_mvgr_2',
  'm_construction', 'm_ounz', 'm_width', 'm_weave_01', 'm_weave_02',
  'm_count', 'm_composition', 'm_finish', 'm_gsm', 'm_lycra',
  'approval_status', 'approved_at', 'approved_by', 'sap_sync_status', 'sap_sync_message',
  'user_name', 'created_at', 'updated_at',
];

/**
 * GET /api/admin/fabric-article-data/export
 * Admin-only (this whole router is mounted behind `requireAdmin`). Dumps
 * every column and every row of fabric_article_data as-is — a raw `SELECT *`
 * so the export can never silently drop a column the Prisma model hasn't
 * caught up with yet.
 */
export const downloadFabricArticleDataMaster = async (req: Request, res: Response): Promise<void> => {
  try {
    // Optional ?articleType=uploader|FG — lets a "Download Master" caller
    // export just the uploader-entered rows or just the ones generated from
    // an approved FG presentation, instead of always getting everything.
    const articleTypeParam = req.query.articleType;
    const articleType = typeof articleTypeParam === 'string' && articleTypeParam.trim() ? articleTypeParam.trim() : null;

    const rows: Record<string, any>[] = articleType
      ? await prisma.$queryRaw`
          SELECT * FROM fabric_article_data WHERE fabric_article_type = ${articleType} ORDER BY created_at ASC, id ASC
        `
      : await prisma.$queryRaw`
          SELECT * FROM fabric_article_data ORDER BY created_at ASC, id ASC
        `;

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('FABRIC ARTICLE DATA');

    // 'id' is Supabase's own surrogate primary key — not meaningful to
    // whoever opens this file, so it's dropped here same as everywhere else
    // in the Expense Data views; every other column ships as-is, reordered
    // to match the View Data page (relevant fields first, workflow/audit
    // fields last) instead of raw Postgres column order.
    const availableColumns = (rows.length > 0 ? Object.keys(rows[0]) : FABRIC_ARTICLE_DATA_EXPORT_COLUMN_ORDER).filter(
      (h) => h !== 'id'
    );
    const orderedKnown = FABRIC_ARTICLE_DATA_EXPORT_COLUMN_ORDER.filter((h) => availableColumns.includes(h));
    const remaining = availableColumns.filter((h) => !FABRIC_ARTICLE_DATA_EXPORT_COLUMN_ORDER.includes(h));
    const headers = [...orderedKnown, ...remaining];

    const headerRow = ws.addRow(headers.map((h) => h.toUpperCase()));
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });
    ws.views = [{ state: 'frozen', ySplit: 1 }];

    for (const row of rows) {
      ws.addRow(headers.map((h) => {
        const v = row[h];
        if (v == null) return '';
        if (v instanceof Date) return v.toISOString();
        return typeof v === 'object' ? String(v) : v;
      }));
    }

    ws.columns = headers.map(() => ({ width: 20 }));

    const typeSuffix = articleType ? `_${articleType.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}` : '';
    const filename = `FABRIC_ARTICLE_DATA_MASTER${typeSuffix}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[FabricArticleData] Master export error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// FABRIC ARTICLE MASTER (fabric_article_master)
// ═══════════════════════════════════════════════════════

/**
 * GET /api/admin/fabric-article-master/status
 */
export const getFabricArticleMasterStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; categories: bigint; active: bigint }[]>`
      SELECT COUNT(*)::bigint                                               AS total,
             COUNT(DISTINCT maj_cat)::bigint                                AS categories,
             COUNT(*) FILTER (WHERE UPPER(TRIM(status)) = 'ACT')::bigint   AS active
      FROM fabric_article_master
    `;
    const r = rows[0] ?? { total: 0n, categories: 0n, active: 0n };
    res.json({
      success: true,
      data: { total: Number(r.total), categories: Number(r.categories), active: Number(r.active) },
    });
  } catch (error: any) {
    console.error('[FabricArticleMaster] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/fabric-article-master/template
 */
export const downloadFabricArticleMasterTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('HIERARCHY MASTER');

    // Row 1 — title
    ws.mergeCells('A1:I1');
    const titleCell = ws.getCell('A1');
    titleCell.value = 'FABRIC ARTICLE MASTER UPLOAD';
    titleCell.font = { bold: true, size: 13 };
    titleCell.alignment = { horizontal: 'center' };
    ws.getRow(1).height = 22;

    ws.addRow([]);

    // Row 3 — headers (9 columns matching actual file format)
    const headers = ['SEG', 'DIV', 'SUB DIV', 'MAJ CAT', 'MC CODE', 'MC DES', 'STATUS', 'HSN CD', 'ART_TYPE'];
    const headerRow = ws.addRow(headers);
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    ws.addRow([]);

    // Row 5 — sample rows
    ws.addRow(['FAB', 'D', 'D_C', 'D_C_DBY', '930201011', 'D_C_DBY', 'ACT', '52114200', '2111']);
    ws.addRow(['FAB', 'D', 'D_C', 'D_C_PLN', '930202011', 'D_C_PLN', 'ACT', '52114200', '2111']);

    ws.columns = [
      { width: 8 }, { width: 10 }, { width: 14 }, { width: 18 },
      { width: 14 }, { width: 26 }, { width: 10 }, { width: 12 }, { width: 10 },
    ];

    ws.addRow([]);
    const noteRow = ws.addRow(['⚠ NOTE: Headers in Row 3, data from Row 5. Columns: SEG, DIV, SUB DIV, MAJ CAT, MC CODE, MC DES, STATUS, HSN CD, ART_TYPE.']);
    ws.mergeCells(`A${noteRow.number}:I${noteRow.number}`);
    noteRow.getCell(1).font = { italic: true, size: 10 };
    noteRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="FABRIC_MAJOR_CATEGORY_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[FabricArticleMaster] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/fabric-article-master/download
 * Exports all fabric_article_master rows as .xlsx.
 */
export const downloadFabricArticleMasterData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const rows: any[] = await prisma.$queryRaw`
      SELECT seg, div, sub_div, maj_cat, mc_code, mc_des, status, hsn_cd, art_type
      FROM fabric_article_master
      ORDER BY seg, div, sub_div, maj_cat
    `;

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('FABRIC ARTICLE MASTER');

    const headers = ['SEG', 'DIV', 'SUB DIV', 'MAJ CAT', 'MC CODE', 'MC DES', 'STATUS', 'HSN CD', 'ART_TYPE'];
    const headerRow = ws.addRow(headers);
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    rows.forEach((row) => {
      ws.addRow([
        row.seg ?? '', row.div ?? '', row.sub_div ?? '', row.maj_cat ?? '',
        row.mc_code ?? '', row.mc_des ?? '', row.status ?? '', row.hsn_cd ?? '', row.art_type ?? '',
      ]);
    });

    ws.columns = [
      { width: 10 }, { width: 12 }, { width: 16 }, { width: 22 },
      { width: 14 }, { width: 30 }, { width: 10 }, { width: 12 }, { width: 12 },
    ];

    const filename = `FABRIC_MAJOR_CATEGORY_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[FabricArticleMaster] Download error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/fabric-article-master/upload
 * Accepts Excel with sheet "FAB UPLAODER FORMAT" (or first sheet).
 * The header row is found by name (template: row 3, downloaded data: row 1); data starts below it.
 * Columns: SEG, DIV, SUB DIV, MAJ CAT, MC CODE, MC DES, STATUS, HSN CD, ART_TYPE.
 * Repeated MC CODE + MC DES rows are dropped and reported in the message.
 * seg defaults to "FAB", status defaults to "ACT".
 * Replaces the entire fabric_article_master table.
 */
export const uploadFabricArticleMaster = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    // Accept 'HIERARCHY MASTER' sheet (actual file) or 'FAB UPLAODER FORMAT' (old template) or first sheet
    const ws = wb.getWorksheet('HIERARCHY MASTER') ?? wb.getWorksheet('FAB UPLAODER FORMAT') ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }

    // Columns: A=SEG, B=DIV, C=SUB DIV, D=MAJ CAT, E=MC CODE, F=MC DES, G=STATUS, H=HSN CD, I=ART_TYPE
    const C_SEG = 1, C_DIV = 2, C_SUB = 3, C_MAJ = 4, C_MC = 5, C_DESC = 6, C_STATUS = 7, C_HSN = 8, C_ARTTYPE = 9;
    const cell = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };

    type FabRow = { seg: string; div: string; sub_div: string; maj_cat: string; mc_code: string; mc_des: string; status: string; hsn_cd: string; art_type: string };
    const rows: FabRow[] = [];
    const seen = new Set<string>();
    const duplicateRows: number[] = []; // Excel row numbers repeating an earlier MC CODE + MC DES
    let skipped = 0;

    // Find the header row: the template has it in row 3, the downloaded data file in row 1.
    const norm = (v: string) => v.toUpperCase().replace(/[^A-Z]/g, '');
    let headerRowNo = 0;
    for (let r = 1; r <= Math.min(10, ws.rowCount); r++) {
      const h = ws.getRow(r);
      if (norm(cell(h, C_MAJ)) === 'MAJCAT' && norm(cell(h, C_MC)) === 'MCCODE') { headerRowNo = r; break; }
    }
    const firstDataRow = headerRowNo ? headerRowNo + 1 : 5;

    for (let r = firstDataRow; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const seg    = cell(row, C_SEG) || 'FAB';
      const div    = cell(row, C_DIV);
      const sub    = cell(row, C_SUB);
      const maj    = cell(row, C_MAJ);
      const mc     = cell(row, C_MC);
      const desc   = cell(row, C_DESC);
      const status = cell(row, C_STATUS) || 'ACT';
      const hsn    = cell(row, C_HSN);
      const artType = cell(row, C_ARTTYPE);

      if (!div && !sub && !maj && !mc && !desc) { skipped++; continue; }
      if (!mc || !desc) { skipped++; continue; }
      if (cell(row, C_SEG).startsWith('⚠')) { skipped++; continue; } // the template's note row

      const key = `${mc}||${desc}`;
      if (seen.has(key)) { duplicateRows.push(r); continue; }
      seen.add(key);

      rows.push({ seg, div, sub_div: sub, maj_cat: maj, mc_code: mc, mc_des: desc, status, hsn_cd: hsn, art_type: artType });
    }

    // Nothing usable in the file → keep the current table instead of emptying it.
    if (rows.length === 0) {
      res.status(400).json({ success: false, error: 'No data rows found in the file. Nothing was changed.' });
      return;
    }

    const total = rows.length;
    const categories = new Set(rows.map(r => r.maj_cat)).size;
    const BATCH = 5000;

    console.log(`[FabricArticleMaster] Replacing fabric_article_master — ${total} rows in batches of ${BATCH}...`);

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`TRUNCATE TABLE fabric_article_master RESTART IDENTITY`;
      for (let i = 0; i < rows.length; i += BATCH) {
        const batch = rows.slice(i, i + BATCH);
        await tx.$executeRaw`
          INSERT INTO fabric_article_master (seg, div, sub_div, maj_cat, mc_code, mc_des, status, hsn_cd, art_type, created_at, updated_at)
          SELECT v.seg, v.div, v.sub_div, v.maj_cat, v.mc_code, v.mc_des, v.status, v.hsn_cd, v.art_type, NOW(), NOW()
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
            AS v(seg text, div text, sub_div text, maj_cat text, mc_code text, mc_des text, status text, hsn_cd text, art_type text)
        `;
      }
    }, { timeout: 5 * 60 * 1000 });

    console.log(`[FabricArticleMaster] Done — ${total} rows across ${categories} major categories; ${skipped} rows skipped.`);

    res.json({
      success: true,
      message: `Fabric article master uploaded. Inserted ${total} rows across ${categories} major categories.`
        + (duplicateRows.length > 0
          ? ` ${duplicateRows.length} repeated row${duplicateRows.length > 1 ? 's' : ''} not added (same MC CODE + MC DES as an earlier row): Excel row ${duplicateRows.slice(0, 10).join(', ')}${duplicateRows.length > 10 ? '…' : ''}.`
          : ''),
      data: { uploadedAt: new Date().toISOString(), fileName: req.file.originalname, total, categories, skipped, duplicates: duplicateRows.length },
    });
  } catch (error: any) {
    console.error('[FabricArticleMaster] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// FABRIC GRID VALUES (fabric_maj_cat_grid_values)
// One row per (characteristic, code) + full form — the Fabric FAB dropdowns (M_FAB_DIV, M_YARN, …).
// Template, download and upload share one layout (title row 1, headers row 3, data from row 5),
// so a downloaded file can be edited and uploaded again.
// ═══════════════════════════════════════════════════════

const FABRIC_GRID_SHEET = 'FABRIC GRID VALUES';
const FABRIC_GRID_HEADERS = ['CHARACTERISTIC', 'CODE', 'FULL FORM'];

const buildFabricGridWorkbook = (rows: { characteristic: string; code: string; full_form: string }[], title: string) => {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(FABRIC_GRID_SHEET);

  ws.mergeCells('A1:C1');
  const titleCell = ws.getCell('A1');
  titleCell.value = title;
  titleCell.font = { bold: true, size: 13 };
  titleCell.alignment = { horizontal: 'center' };
  ws.getRow(1).height = 22;
  ws.addRow([]);

  const headerRow = ws.addRow(FABRIC_GRID_HEADERS);
  headerRow.eachCell((cell: any) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
    cell.alignment = { horizontal: 'center' };
  });
  ws.addRow([]);

  rows.forEach((r) => ws.addRow([r.characteristic, r.code, r.full_form]));
  ws.columns = [{ width: 22 }, { width: 18 }, { width: 50 }];
  return { wb, ws };
};

/**
 * GET /api/admin/fabric-grid-values/status
 */
export const getFabricGridValuesStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; characteristics: bigint; updated_at: Date | null }[]>`
      SELECT COUNT(*)::bigint                       AS total,
             COUNT(DISTINCT characteristic)::bigint AS characteristics,
             MAX(updated_at)                        AS updated_at
      FROM fabric_maj_cat_grid_values
    `;
    const r = rows[0];
    res.json({
      success: true,
      data: {
        total: Number(r?.total ?? 0),
        characteristics: Number(r?.characteristics ?? 0),
        uploadedAt: r?.updated_at ? new Date(r.updated_at).toISOString() : undefined,
      },
    });
  } catch (error: any) {
    console.error('[FabricGridValues] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/fabric-grid-values/template
 */
export const downloadFabricGridValuesTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const { wb, ws } = buildFabricGridWorkbook([
      { characteristic: 'M_FAB_DIV', code: 'K', full_form: 'KNIT' },
      { characteristic: 'M_FAB_DIV', code: 'W', full_form: 'WOVEN' },
      { characteristic: 'M_YARN', code: 'C', full_form: 'COTTON' },
    ], 'FABRIC GRID VALUES UPLOAD');

    ws.addRow([]);
    const noteRow = ws.addRow([
      '⚠ NOTE: Headers in Row 3, data from Row 5. Keep CHARACTERISTIC names exactly as today '
      + '(M_FAB_DIV, M_YARN, FAB_MAIN_MVGR-1, FAB-MAIN-MVGR-2, WEAVE-01, WEAVE 02, M_COMPOSITION, …). '
      + 'Upload replaces the whole table.',
    ]);
    ws.mergeCells(`A${noteRow.number}:C${noteRow.number}`);
    noteRow.getCell(1).font = { italic: true, size: 10 };
    noteRow.getCell(1).alignment = { wrapText: true };
    noteRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };
    noteRow.height = 42;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="FABRIC_GRID_VALUES_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[FabricGridValues] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/fabric-grid-values/download
 * All rows, in the upload layout.
 */
export const downloadFabricGridValuesData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ characteristic: string; code: string; full_form: string }[]>`
      SELECT characteristic, code, full_form
      FROM fabric_maj_cat_grid_values
      ORDER BY characteristic, id
    `;
    const { wb } = buildFabricGridWorkbook(rows, 'FABRIC GRID VALUES');

    const filename = `FABRIC_GRID_VALUES_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[FabricGridValues] Download error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/fabric-grid-values/upload
 * Sheet "FABRIC GRID VALUES" (or first sheet), headers row 3, data from row 5:
 * A=CHARACTERISTIC, B=CODE, C=FULL FORM. Replaces the whole table. A file with no
 * valid rows is rejected so the dropdowns are never wiped by a wrong file.
 */
export const uploadFabricGridValues = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);
    const ws = wb.getWorksheet(FABRIC_GRID_SHEET) ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }

    const cell = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };

    const rows: { characteristic: string; code: string; full_form: string }[] = [];
    const seen = new Set<string>();
    let skipped = 0;
    let duplicates = 0;

    for (let r = 5; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const characteristic = cell(row, 1);
      const code = cell(row, 2);
      const fullForm = cell(row, 3);
      if (!characteristic && !code && !fullForm) continue;            // blank line
      if (characteristic.startsWith('⚠')) continue;                    // template note
      if (!characteristic || !code || !fullForm
        || characteristic.length > 50 || code.length > 100 || fullForm.length > 500) { skipped++; continue; }
      const key = `${characteristic}||${code}`;
      if (seen.has(key)) { duplicates++; continue; }
      seen.add(key);
      rows.push({ characteristic, code, full_form: fullForm });
    }

    if (rows.length === 0) {
      res.status(400).json({
        success: false,
        error: 'No valid rows found (need CHARACTERISTIC, CODE and FULL FORM from row 5). The table was not changed.',
      });
      return;
    }

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`TRUNCATE TABLE fabric_maj_cat_grid_values RESTART IDENTITY`;
      await tx.$executeRaw`
        INSERT INTO fabric_maj_cat_grid_values (characteristic, code, full_form, created_at, updated_at)
        SELECT v.characteristic, v.code, v.full_form, NOW(), NOW()
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
          AS v(characteristic text, code text, full_form text)
      `;
    }, { timeout: 60 * 1000 });

    const characteristics = new Set(rows.map((r) => r.characteristic)).size;
    console.log(`[FabricGridValues] Replaced — ${rows.length} rows, ${characteristics} characteristics; ${skipped} skipped, ${duplicates} duplicates.`);

    res.json({
      success: true,
      message: `Fabric grid values uploaded. ${rows.length} values across ${characteristics} characteristics`
        + (skipped || duplicates ? ` (${skipped} incomplete and ${duplicates} duplicate rows skipped).` : '.'),
      data: {
        uploadedAt: new Date().toISOString(), fileName: req.file.originalname,
        total: rows.length, characteristics, skipped: skipped + duplicates,
      },
    });
  } catch (error: any) {
    console.error('[FabricGridValues] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// BODY ARTICLE DATA (body_article_data)
// ═══════════════════════════════════════════════════════

const BODY_ARTICLE_DATA_COLUMNS = [
  { key: 'division', column: 'division', header: 'DIVISION', type: 'text', maxLength: 100 },
  { key: 'subDivision', column: 'sub_division', header: 'SUB_DIVISION', type: 'text', maxLength: 100 },
  { key: 'majorCategory', column: 'major_category', header: 'MAJOR_CATEGORY', type: 'text', maxLength: 200 },
  { key: 'mcCode', column: 'mc_code', header: 'MC_CODE', type: 'text', maxLength: 50 },
  { key: 'bodyArticleNumber', column: 'body_article_number', header: 'BODY_ARTICLE_NUMBER', type: 'text', maxLength: 100 },
  { key: 'bodyArticleDescription', column: 'body_article_description', header: 'BODY_ARTICLE_DESCRIPTION', type: 'text', maxLength: 255 },
  { key: 'mCollarType', column: 'm_collar_type', header: 'M_COLLAR_TYPE', type: 'text', maxLength: 100 },
  { key: 'mCollarStyle', column: 'm_collar_style', header: 'M_COLLAR_STYLE', type: 'text', maxLength: 100 },
  { key: 'mNeckType', column: 'm_neck_type', header: 'M_NECK_TYPE', type: 'text', maxLength: 100 },
  { key: 'mNeckStyle', column: 'm_neck_style', header: 'M_NECK_STYLE', type: 'text', maxLength: 100 },
  { key: 'mPlacket', column: 'm_placket', header: 'M_PLACKET', type: 'text', maxLength: 100 },
  { key: 'mBltType', column: 'm_blt_type', header: 'M_BLT_TYPE', type: 'text', maxLength: 100 },
  { key: 'mBltStyle', column: 'm_blt_style', header: 'M_BLT_STYLE', type: 'text', maxLength: 100 },
  { key: 'mSleevesMainStyle', column: 'm_sleeves_main_style', header: 'M_SLEEVES_MAIN_STYLE', type: 'text', maxLength: 100 },
  { key: 'mSleeveFold', column: 'm_sleeve_fold', header: 'M_SLEEVE_FOLD', type: 'text', maxLength: 100 },
  { key: 'mBtmFold', column: 'm_btm_fold', header: 'M_BTM_FOLD', type: 'text', maxLength: 100 },
  { key: 'mNoOfPocket', column: 'm_no_of_pocket', header: 'M_NO_OF_POCKET', type: 'text', maxLength: 100 },
  { key: 'mPocket', column: 'm_pocket', header: 'M_POCKET', type: 'text', maxLength: 100 },
  { key: 'mExtraPocket', column: 'm_extra_pocket', header: 'M_EXTRA_POCKET', type: 'text', maxLength: 100 },
  { key: 'mFit', column: 'm_fit', header: 'M_FIT', type: 'text', maxLength: 100 },
  { key: 'mBodyStyle', column: 'm_body_style', header: 'M_BODY_STYLE', type: 'text', maxLength: 100 },
  { key: 'mLength', column: 'm_length', header: 'M_LENGTH', type: 'text', maxLength: 100 },
  { key: 'mSet', column: 'm_set', header: 'M_SET', type: 'text', maxLength: 100 },
  { key: 'width', column: 'width', header: 'WIDTH', type: 'number' },
] as const;

/**
 * GET /api/admin/body-article-data/status
 */
export const getBodyArticleDataStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; bodyArticles: bigint }[]>`
      SELECT COUNT(*)::bigint                                  AS total,
             COUNT(DISTINCT body_article_number)::bigint        AS "bodyArticles"
      FROM body_article_data
      WHERE body_article_number IS NOT NULL AND TRIM(body_article_number) <> ''
    `;
    const r = rows[0] ?? { total: 0n, bodyArticles: 0n };
    res.json({
      success: true,
      data: { total: Number(r.total), bodyArticles: Number(r.bodyArticles) },
    });
  } catch (error: any) {
    console.error('[BodyArticleData] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/body-article-data/template
 */
export const downloadBodyArticleDataTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('BODY UPLOADER FORMAT');

    const lastCol = String.fromCharCode('A'.charCodeAt(0) + BODY_ARTICLE_DATA_COLUMNS.length - 1);

    // Row 1 — title
    ws.mergeCells(`A1:${lastCol}1`);
    const titleCell = ws.getCell('A1');
    titleCell.value = 'BODY ARTICLE DATA UPLOAD';
    titleCell.font = { bold: true, size: 13 };
    titleCell.alignment = { horizontal: 'center' };
    ws.getRow(1).height = 22;

    ws.addRow([]);

    // Row 3 — headers
    const headers = BODY_ARTICLE_DATA_COLUMNS.map((c) => c.header);
    const headerRow = ws.addRow(headers);
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    ws.addRow([]);

    // Row 5 — sample rows
    ws.addRow(['MENSWEAR', 'KNITS', 'T-SHIRTS', 'MC101', 'BA0001', 'Round Neck Half Sleeve Body', 'ROUND', 'PLAIN', 'ROUND', 'PLAIN', 'NO PLACKET', 'NA', 'NA', 'HALF SLEEVE', 'PLAIN', 'STRAIGHT', '1', 'PATCH', 'NA', 'REGULAR', 'STRAIGHT', 'REGULAR', 'SET-1', 12.5, 8.25, 1.35, 58]);
    ws.addRow(['MENSWEAR', 'WOVENS', 'SHIRTS', 'MC205', 'BA0002', 'Collar Full Sleeve Body', 'SHIRT COLLAR', 'PLAIN', 'NA', 'NA', 'FULL PLACKET', 'BUTTON', 'PLAIN', 'FULL SLEEVE', 'NA', 'STRAIGHT', '2', 'PATCH', 'NA', 'REGULAR', 'STRAIGHT', 'LONG', 'SET-2', 15.75, 9.5, 1.6, 58]);

    ws.columns = BODY_ARTICLE_DATA_COLUMNS.map((c) => ({ width: c.type === 'number' ? 12 : 20 }));

    ws.addRow([]);
    const noteRow = ws.addRow([
      '⚠ NOTE: Headers in Row 3, data from Row 5. BODY_ARTICLE_NUMBER is required — rows matching an existing Body Article Number are updated, others are inserted. Approval/SAP-sync data is never modified by this upload.',
    ]);
    ws.mergeCells(`A${noteRow.number}:${lastCol}${noteRow.number}`);
    noteRow.getCell(1).font = { italic: true, size: 10 };
    noteRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="BODY_ARTICLE_DATA_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[BodyArticleData] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/body-article-data/upload
 * Accepts Excel with sheet "BODY UPLOADER FORMAT" (or first sheet).
 * Headers in row 3, data from row 5, columns per BODY_ARTICLE_DATA_COLUMNS (A..).
 * Rows are matched to existing body_article_data rows by BODY_ARTICLE_NUMBER:
 *   - a match updates only the master fields listed above (construction attributes +
 *     CMTP_COST/CMP_COST/FAB_CONS/WIDTH), leaving approval/SAP-sync/workflow columns untouched.
 *   - no match inserts a new master row.
 * The rest of the table (rows created by the approver's Body & Construction flow) is left alone.
 */
export const uploadBodyArticleData = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.getWorksheet('BODY UPLOADER FORMAT') ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }

    const cell = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };
    const num = (v: string): number | null => {
      if (v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };

    const bodyArticleNumberIdx = BODY_ARTICLE_DATA_COLUMNS.findIndex((c) => c.column === 'body_article_number');

    const rowsByKey = new Map<string, Record<string, any>>();
    let skipped = 0;
    let truncated = 0;
    // A number repeated inside one sheet can only end up as a single row, so the
    // later occurrence wins. That used to happen silently and made an upload of
    // 679 rows look like it had lost 84 of them — count and report it instead.
    const duplicateRows: { bodyArticleNumber: string; row: number; supersedesRow: number }[] = [];
    const firstRowOf = new Map<string, number>();

    // Row 4 is a blank spacer in the pristine template (header is row 3, samples start row 5) —
    // but nothing stops someone from typing a real row into it instead of leaving it empty, and a
    // strict "start at row 5" scan would silently drop that row without even counting it as skipped.
    // Scanning from row 4 costs nothing when it's actually blank (the empty-row check below skips it).
    for (let r = 4; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const values = BODY_ARTICLE_DATA_COLUMNS.map((_, i) => cell(row, i + 1));

      if (values.every((v) => v === '')) { skipped++; continue; }

      // The trailing "⚠ NOTE: ..." row is a merged cell spanning every column, so
      // ExcelJS reports that same note text back in each column when re-read — skip it
      // instead of treating it as a data row (its Body Article Number would be the note text).
      if (values[0].startsWith('⚠') || (values[0] === values[values.length - 1] && values[0].toUpperCase().includes('NOTE:'))) {
        skipped++;
        continue;
      }

      if (!values[bodyArticleNumberIdx]) { skipped++; continue; }

      const record: Record<string, any> = {};
      BODY_ARTICLE_DATA_COLUMNS.forEach((c, i) => {
        if (c.type === 'number') {
          record[c.column] = num(values[i]);
          return;
        }
        let v: string | null = values[i] || null;
        if (v && 'maxLength' in c && v.length > c.maxLength) {
          v = v.slice(0, c.maxLength);
          truncated++;
        }
        record[c.column] = v;
      });

      const key = record.body_article_number as string;
      const previousRow = firstRowOf.get(key);
      if (previousRow !== undefined) {
        duplicateRows.push({ bodyArticleNumber: key, row: r, supersedesRow: previousRow });
      }
      firstRowOf.set(key, r);
      rowsByKey.set(key, record);
    }

    const rows = Array.from(rowsByKey.values());
    const total = rows.length;
    const BATCH = 2000;

    console.log(`[BodyArticleData] Upserting ${total} body article master rows in batches of ${BATCH}...`);

    let updated = 0;
    let inserted = 0;

    await prisma.$transaction(async (tx) => {
      const existing = await tx.$queryRaw<{ body_article_number: string }[]>`
        SELECT DISTINCT body_article_number FROM body_article_data
        WHERE body_article_number = ANY(${rows.map((r) => r.body_article_number)})
      `;
      const existingKeys = new Set(existing.map((e) => e.body_article_number));

      const toUpdate = rows.filter((r) => existingKeys.has(r.body_article_number));
      const toInsert = rows.filter((r) => !existingKeys.has(r.body_article_number));

      for (let i = 0; i < toUpdate.length; i += BATCH) {
        const batch = toUpdate.slice(i, i + BATCH);
        const affected = await tx.$executeRaw`
          UPDATE body_article_data AS b SET
            division                 = v.division,
            sub_division             = v.sub_division,
            major_category           = v.major_category,
            mc_code                  = v.mc_code,
            body_article_description = v.body_article_description,
            m_collar_type            = v.m_collar_type,
            m_collar_style           = v.m_collar_style,
            m_neck_type              = v.m_neck_type,
            m_neck_style             = v.m_neck_style,
            m_placket                = v.m_placket,
            m_blt_type               = v.m_blt_type,
            m_blt_style              = v.m_blt_style,
            m_sleeves_main_style     = v.m_sleeves_main_style,
            m_sleeve_fold            = v.m_sleeve_fold,
            m_btm_fold               = v.m_btm_fold,
            m_no_of_pocket           = v.m_no_of_pocket,
            m_pocket                 = v.m_pocket,
            m_extra_pocket           = v.m_extra_pocket,
            m_fit                    = v.m_fit,
            m_body_style             = v.m_body_style,
            m_length                 = v.m_length,
            m_set                    = v.m_set,
            cmtp_cost                = v.cmtp_cost,
            cmp_cost                 = v.cmp_cost,
            fab_cons                 = v.fab_cons,
            width                    = v.width,
            -- Never reclassify an article the approver flow owns: an upload may
            -- refresh an FG row's construction data but must leave it typed FG,
            -- so UPLOADER and FG stay separate. Anything else normalises to
            -- 'UPLOADER' (this also lifts legacy lowercase 'uploader' rows).
            body_article_type        = CASE WHEN b.body_article_type = 'FG'
                                            THEN b.body_article_type ELSE 'UPLOADER' END,
            updated_at               = NOW()
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS v(
            body_article_number text, body_article_description text,
            division text, sub_division text, major_category text, mc_code text,
            m_collar_type text, m_collar_style text, m_neck_type text, m_neck_style text,
            m_placket text, m_blt_type text, m_blt_style text, m_sleeves_main_style text,
            m_sleeve_fold text, m_btm_fold text, m_no_of_pocket text, m_pocket text,
            m_extra_pocket text, m_fit text, m_body_style text, m_length text, m_set text,
            cmtp_cost numeric, cmp_cost numeric, fab_cons numeric, width numeric
          )
          WHERE b.body_article_number = v.body_article_number
        `;
        updated += Number(affected);
      }

      for (let i = 0; i < toInsert.length; i += BATCH) {
        const batch = toInsert.slice(i, i + BATCH);
        const affected = await tx.$executeRaw`
          INSERT INTO body_article_data (
            id, body_article_number, body_article_description,
            division, sub_division, major_category, mc_code,
            m_collar_type, m_collar_style, m_neck_type, m_neck_style,
            m_placket, m_blt_type, m_blt_style, m_sleeves_main_style,
            m_sleeve_fold, m_btm_fold, m_no_of_pocket, m_pocket,
            m_extra_pocket, m_fit, m_body_style, m_length, m_set,
            cmtp_cost, cmp_cost, fab_cons, width,
            approval_status, sap_sync_status, body_article_type, created_at, updated_at
          )
          SELECT gen_random_uuid()::text, v.body_article_number, v.body_article_description,
            v.division, v.sub_division, v.major_category, v.mc_code,
            v.m_collar_type, v.m_collar_style, v.m_neck_type, v.m_neck_style,
            v.m_placket, v.m_blt_type, v.m_blt_style, v.m_sleeves_main_style,
            v.m_sleeve_fold, v.m_btm_fold, v.m_no_of_pocket, v.m_pocket,
            v.m_extra_pocket, v.m_fit, v.m_body_style, v.m_length, v.m_set,
            v.cmtp_cost, v.cmp_cost, v.fab_cons, v.width,
            'PENDING', 'NOT_SYNCED', 'UPLOADER', NOW(), NOW()
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS v(
            body_article_number text, body_article_description text,
            division text, sub_division text, major_category text, mc_code text,
            m_collar_type text, m_collar_style text, m_neck_type text, m_neck_style text,
            m_placket text, m_blt_type text, m_blt_style text, m_sleeves_main_style text,
            m_sleeve_fold text, m_btm_fold text, m_no_of_pocket text, m_pocket text,
            m_extra_pocket text, m_fit text, m_body_style text, m_length text, m_set text,
            cmtp_cost numeric, cmp_cost numeric, fab_cons numeric, width numeric
          )
        `;
        inserted += Number(affected);
      }
    }, { timeout: 5 * 60 * 1000 });

    const dataRows = total + duplicateRows.length;
    console.log(
      `[BodyArticleData] Done — ${dataRows} data rows read, ${duplicateRows.length} superseded by a later row with the ` +
      `same number, ${total} unique article numbers: ${inserted} inserted, ${updated} updated, ${skipped} blank/note rows, ` +
      `${truncated} values truncated.`,
    );

    res.json({
      success: true,
      message: `Body article data uploaded. Inserted ${inserted}, updated ${updated} rows.`
        + (duplicateRows.length > 0
          ? ` ${dataRows} data rows contained only ${total} distinct Body Article Numbers — `
            + `${duplicateRows.length} row(s) repeated a number already in the sheet and were merged into it (the later row wins).`
          : '')
        + (truncated > 0 ? ` ${truncated} value(s) exceeded a column's length limit and were truncated.` : ''),
      data: {
        uploadedAt: new Date().toISOString(),
        fileName: req.file.originalname,
        dataRows,
        total,
        inserted,
        updated,
        skipped,
        truncated,
        duplicates: duplicateRows.length,
        // Enough to find them in the sheet without returning all 84.
        duplicateSample: duplicateRows.slice(0, 50),
      },
    });
  } catch (error: any) {
    console.error('[BodyArticleData] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/body-article-data/delete-template
 * A minimal template for bulk-deleting body_article_data rows: one column,
 * BODY_ARTICLE_NUMBER. See downloadFabricArticleDataDeleteTemplate above for
 * why there's deliberately no sample data row.
 */
export const downloadBodyArticleDataDeleteTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('BODY ARTICLE DATA DELETE');

    const titleCell = ws.getCell('A1');
    titleCell.value = 'BODY ARTICLE DATA — BULK DELETE';
    titleCell.font = { bold: true, size: 13 };
    ws.getRow(1).height = 22;

    ws.addRow([]);

    const headerRow = ws.addRow(['BODY_ARTICLE_NUMBER']);
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC62828' } };
      cell.alignment = { horizontal: 'center' };
    });

    const noteRow = ws.addRow([
      '⚠ List one Body Article Number per row below (starting Row 5). Matching rows are PERMANENTLY deleted — but only after you confirm in the app. Numbers not found here are skipped, never created.',
    ]);
    noteRow.getCell(1).font = { italic: true, size: 10 };
    noteRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };

    ws.columns = [{ width: 30 }];

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="BODY_ARTICLE_DATA_DELETE_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[BodyArticleData] Delete template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/body-article-data/bulk-delete/preview
 * Parses an uploaded delete-template Excel (BODY_ARTICLE_NUMBER, one per row
 * from row 5) and reports which numbers match existing body_article_data
 * rows — nothing is deleted here. The frontend holds on to `matchedArticleNumbers`
 * from the response and sends it back to .../bulk-delete/confirm.
 */
export const previewBodyArticleDataBulkDelete = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.getWorksheet('BODY ARTICLE DATA DELETE') ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }

    const cell = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };

    const seen = new Set<string>();
    const articleNumbers: string[] = [];
    for (let r = 5; r <= ws.rowCount; r++) {
      const value = cell(ws.getRow(r), 1);
      if (!value || seen.has(value)) continue;
      seen.add(value);
      articleNumbers.push(value);
    }

    if (articleNumbers.length === 0) {
      res.status(400).json({ success: false, error: 'No Body Article Numbers found in the file (expected one per row, starting Row 5).' });
      return;
    }
    if (articleNumbers.length > MAX_BULK_DELETE_KEYS) {
      res.status(400).json({ success: false, error: `Too many rows — max ${MAX_BULK_DELETE_KEYS} article numbers per delete batch.` });
      return;
    }

    const matched = await prisma.bodyArticleData.findMany({
      where: { bodyArticleNumber: { in: articleNumbers } },
      select: { id: true, bodyArticleNumber: true, bodyArticleDescription: true },
    });
    const matchedNumbers = matched.map((m) => m.bodyArticleNumber).filter((v): v is string => !!v);
    const matchedSet = new Set(matchedNumbers);
    const unmatched = articleNumbers.filter((n) => !matchedSet.has(n));

    res.json({
      success: true,
      data: {
        totalRequested: articleNumbers.length,
        matchedCount: matched.length,
        unmatchedCount: unmatched.length,
        matched: matched.slice(0, 200),
        matchedArticleNumbers: matchedNumbers,
        unmatchedSample: unmatched.slice(0, 50),
      },
    });
  } catch (error: any) {
    console.error('[BodyArticleData] Bulk delete preview error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/body-article-data/bulk-delete/confirm
 * Body: { articleNumbers: string[] } — normally the `matchedArticleNumbers`
 * list a prior .../bulk-delete/preview call returned. Permanently deletes
 * every body_article_data row whose body_article_number is in that list.
 */
export const confirmBodyArticleDataBulkDelete = async (req: Request, res: Response): Promise<void> => {
  try {
    const { articleNumbers } = req.body as { articleNumbers?: unknown };
    const keys = Array.isArray(articleNumbers)
      ? [...new Set(articleNumbers.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()))]
      : [];
    if (keys.length === 0) {
      res.status(400).json({ success: false, error: 'articleNumbers must be a non-empty array.' });
      return;
    }
    if (keys.length > MAX_BULK_DELETE_KEYS) {
      res.status(400).json({ success: false, error: `Too many rows — max ${MAX_BULK_DELETE_KEYS} article numbers per delete batch.` });
      return;
    }

    const BATCH = 1000;
    let deletedCount = 0;
    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < keys.length; i += BATCH) {
        const chunk = keys.slice(i, i + BATCH);
        const { count } = await tx.bodyArticleData.deleteMany({ where: { bodyArticleNumber: { in: chunk } } });
        deletedCount += count;
      }
    }, { timeout: 5 * 60 * 1000 });

    console.log(`[BodyArticleData] Bulk delete — ${deletedCount} row(s) deleted for ${keys.length} requested article number(s).`);

    res.json({ success: true, data: { deletedCount } });
  } catch (error: any) {
    console.error('[BodyArticleData] Bulk delete confirm error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Column order for the Body Article Data export — same relevant-data-first,
// workflow/audit-fields-last order as the View Data page's own column config
// (EXPENSE_TABLE_REGISTRY['body-article-data']); see the Fabric Article Data
// export's column-order constant above for why unlisted columns still ship,
// just appended at the end.
const BODY_ARTICLE_DATA_EXPORT_COLUMN_ORDER = [
  'body_article_number', 'body_article_description', 'body_article_type',
  'division', 'sub_division', 'major_category', 'mc_code', 'article_number', 'flat_id',
  'vendor_name', 'vendor_code', 'season', 'year', 'hsn_tax_code',
  'm_collar_type', 'm_collar_style', 'm_neck_type', 'm_neck_style', 'm_placket',
  'm_blt_type', 'm_blt_style', 'm_sleeves_main_style', 'm_sleeve_fold', 'm_btm_fold',
  'm_no_of_pocket', 'm_pocket', 'm_extra_pocket', 'm_fit', 'm_body_style', 'm_length', 'm_set',
  'width',
  'approval_status', 'approved_at', 'approved_by', 'sap_sync_status', 'sap_sync_message',
  'user_name', 'created_at', 'updated_at',
];

/**
 * GET /api/admin/body-article-data/export
 * Admin-only (this whole router is mounted behind `requireAdmin`). Same
 * shape as the Fabric Article Data master export: a raw `SELECT *` so a
 * newly added column (see FABRIC_RATE there) is always included with no
 * further code change, minus the surrogate `id` primary key.
 */
export const downloadBodyArticleDataMaster = async (req: Request, res: Response): Promise<void> => {
  try {
    // Optional ?articleType=uploader|FG — lets a "Download Master" caller
    // export just the uploader-entered rows or just the ones generated from
    // an approved FG presentation, instead of always getting everything.
    const articleTypeParam = req.query.articleType;
    const articleType = typeof articleTypeParam === 'string' && articleTypeParam.trim() ? articleTypeParam.trim() : null;

    // Same rule as the View Data page this button sits on
    // (EXPENSE_TABLE_REGISTRY['body-article-data'].baseWhere): approved FG
    // articles plus every bulk-uploaded row, which carries no approval of its own.
    const rows: Record<string, any>[] = articleType
      ? await prisma.$queryRaw`
          SELECT * FROM body_article_data
          WHERE (approval_status = 'APPROVED' OR body_article_type = 'UPLOADER')
            AND body_article_type = ${articleType}
          ORDER BY created_at ASC, id ASC
        `
      : await prisma.$queryRaw`
          SELECT * FROM body_article_data
          WHERE approval_status = 'APPROVED' OR body_article_type = 'UPLOADER'
          ORDER BY created_at ASC, id ASC
        `;

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('BODY ARTICLE DATA');

    // 'id' is Supabase's own surrogate primary key — not meaningful to
    // whoever opens this file, so it's dropped here same as the Fabric
    // Article Data master export; every other column ships as-is, reordered
    // to match the View Data page (relevant fields first, workflow/audit
    // fields last) instead of raw Postgres column order.
    const availableColumns = (rows.length > 0 ? Object.keys(rows[0]) : BODY_ARTICLE_DATA_EXPORT_COLUMN_ORDER).filter(
      (h) => h !== 'id'
    );
    const orderedKnown = BODY_ARTICLE_DATA_EXPORT_COLUMN_ORDER.filter((h) => availableColumns.includes(h));
    const remaining = availableColumns.filter((h) => !BODY_ARTICLE_DATA_EXPORT_COLUMN_ORDER.includes(h));
    const headers = [...orderedKnown, ...remaining];

    const headerRow = ws.addRow(headers.map((h) => h.toUpperCase()));
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });
    ws.views = [{ state: 'frozen', ySplit: 1 }];

    for (const row of rows) {
      ws.addRow(headers.map((h) => {
        const v = row[h];
        if (v == null) return '';
        if (v instanceof Date) return v.toISOString();
        return typeof v === 'object' ? String(v) : v;
      }));
    }

    ws.columns = headers.map(() => ({ width: 20 }));

    const typeSuffix = articleType ? `_${articleType.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}` : '';
    const filename = `BODY_ARTICLE_DATA_MASTER${typeSuffix}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[BodyArticleData] Master export error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

export const getMajorCategories = async (req: Request, res: Response) => {
  const { division } = req.query;
  const where: any = { mcStatus: 'ACT' };
  if (division && typeof division === 'string' && division.trim()) {
    where.div = { equals: division.trim().toUpperCase() === 'MEN' ? 'MENS' : division.trim().toUpperCase(), mode: 'insensitive' };
  }
  const rows = await prisma.majorCategoryDetails.findMany({
    where,
    select: { majCat: true },
    orderBy: { majCat: 'asc' },
  });
  const data = rows.map((r) => r.majCat).filter(Boolean) as string[];
  res.json({ success: true, data });
};
// ═══════════════════════════════════════════════════════
// BROADER MENU (broader_menu) — BM-H sheet of the Broader Menu workbook
// ═══════════════════════════════════════════════════════

type BroaderMenuColumn = {
  /** DB column name. */
  column: string;
  /** Header text as it appears in the source workbook's header row, matched
   * after `normalizeHeader` (case/whitespace/punctuation-insensitive). */
  header: string;
  type: 'text' | 'int' | 'decimal' | 'date';
  maxLength?: number;
  /** Column width used when generating the template. */
  width?: number;
};

/**
 * The BM-H columns mirrored into `broader_menu`, in template order.
 *
 * Rows are matched to the sheet BY HEADER NAME, not by position, so this works
 * both on the 138-column source workbook (whose middle 84 columns are a
 * per-store density block we don't store) and on the clean template this
 * module generates. Any non-zero value found in an unmapped column is counted
 * and reported back rather than silently dropped.
 */
const BROADER_MENU_COLUMNS: BroaderMenuColumn[] = [
  { column: 'sn',                header: 'SN',                              type: 'int',     width: 8 },
  { column: 'mc_cd',             header: 'MC CD',                           type: 'int',     width: 14 },
  { column: 'seg',               header: 'SEG',                             type: 'text', maxLength: 50,  width: 10 },
  { column: 'div',               header: 'DIV',                             type: 'text', maxLength: 50,  width: 12 },
  { column: 'sub_div',           header: 'SUB_DIV',                         type: 'text', maxLength: 50,  width: 14 },
  { column: 'maj_cat_cd',        header: 'MAJ_CAT_CD',                      type: 'int',     width: 12 },
  { column: 'maj_cat_nm',        header: 'MAJ_CAT_NM',                      type: 'text', maxLength: 200, width: 26 },
  { column: 'sub_cat_cd',        header: 'SUB_CAT CD',                      type: 'int',     width: 12 },
  { column: 'sub_cat_desc',      header: 'SUB_CAT DESC',                    type: 'text', maxLength: 200, width: 26 },
  { column: 'mc_desc',           header: 'MC_DESC',                         type: 'text', maxLength: 300, width: 28 },
  { column: 'ssn',               header: 'SSN',                             type: 'text', maxLength: 20,  width: 8 },
  { column: 'mc_stat',           header: 'MC STAT',                         type: 'text', maxLength: 20,  width: 10 },
  { column: 'sub_cat_stat',      header: 'SUB CAT STAT',                    type: 'text', maxLength: 20,  width: 12 },
  { column: 'maj_cat_stat',      header: 'MAJ_CAT_ST',                      type: 'text', maxLength: 20,  width: 12 },
  { column: 'size_applicable',   header: 'SIZE APPLICABLE',                 type: 'text', maxLength: 10,  width: 12 },
  { column: 'div_stat',          header: 'DIV STAT',                        type: 'text', maxLength: 20,  width: 10 },
  { column: 'mc_pk_sz',          header: 'MC PK_SZ',                        type: 'int',     width: 10 },
  { column: 'sub_cat_pk_sz',     header: 'SUB _CAT PK_SZ',                  type: 'int',     width: 12 },
  { column: 'no_of_options',     header: 'NO. OF OPTIONS (SUB CAT)',        type: 'int',     width: 14 },
  { column: 'avg_density',       header: 'AVG DENSITY',                     type: 'decimal', width: 12 },
  { column: 'acc_density',       header: 'ACC DENSITY ( DISP-Q-PER OPTION', type: 'decimal', width: 14 },
  { column: 'wg_density',        header: 'WG/7FT DENSITY',                  type: 'decimal', width: 12 },
  { column: 'fg_46ft_density',   header: 'FG-4.6FT DENSITY',                type: 'decimal', width: 12 },
  { column: 'fg_5ft_density',    header: 'FG-5FT DENSITY',                  type: 'decimal', width: 12 },
  { column: 'fg_4a_density',     header: 'FG-4A DENSITY',                   type: 'decimal', width: 12 },
  { column: 'fg_8a_density',     header: 'FG-8A DENSITY',                   type: 'decimal', width: 12 },
  { column: 'acp',               header: 'ACP',                             type: 'decimal', width: 10 },
  { column: 'old_density',       header: 'OLD DENSITY',                     type: 'decimal', width: 12 },
  { column: 'seq',               header: 'SEQ',                             type: 'int',     width: 8 },
  { column: 'mj_cat_typ',        header: 'MJ-CAT TYP',                      type: 'text', maxLength: 20,  width: 12 },
  { column: 'fixtr',             header: 'FIXTR',                           type: 'text', maxLength: 100, width: 12 },
  { column: 'new_mc_cd',         header: 'NEW MC CD',                       type: 'int',     width: 12 },
  { column: 'new_mc_desc',       header: 'NEW MC DES',                      type: 'text', maxLength: 300, width: 26 },
  { column: 'old_mc_desc',       header: 'OLD MC DESC',                     type: 'text', maxLength: 300, width: 26 },
  { column: 'old_sub_cat_cd',    header: 'OLD SUB_CAT CD',                  type: 'int',     width: 12 },
  { column: 'old_sub_cat_desc',  header: 'OLD SUB CAT DESC',                type: 'text', maxLength: 200, width: 26 },
  { column: 'legacy_mc_desc',    header: 'OLD MC DES',                      type: 'text', maxLength: 300, width: 26 },
  { column: 'effective_date',    header: 'DATE',                            type: 'date',    width: 14 },
  { column: 'remarks',           header: 'REMARKS',                         type: 'text', maxLength: 300, width: 24 },
  { column: 'gm_status',         header: 'GM-13MAR',                        type: 'text', maxLength: 50,  width: 12 },
  { column: 'current_mc_status', header: 'CURRENT MC STATUS',               type: 'text', maxLength: 50,  width: 16 },
  { column: 'full_mc_name',      header: 'FULL MC NAME',                    type: 'text', maxLength: 300, width: 26 },
  { column: 'winter_status',     header: 'WINTER STATUS',                   type: 'text', maxLength: 20,  width: 12 },
];

/** Header text -> comparable key. The workbook's headers carry embedded
 * newlines and inconsistent spacing ("SUB _CAT\nPK_SZ"), so everything that
 * isn't a letter or a digit is dropped before comparing. */
function normalizeHeader(raw: unknown): string {
  return String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** "-" is the sheet's placeholder for "no value", so it reads as null. */
function isBlankCell(v: string): boolean {
  return v === '' || v === '-';
}

function toBroaderMenuInt(v: string): number | null {
  if (isBlankCell(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function toBroaderMenuDecimal(v: string): number | null {
  if (isBlankCell(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * The DATE column is a mix of Excel serial numbers and hand-typed
 * DD.MM.YYYY / DD-MM-YYYY / DD/MM/YYYY strings. Returns an ISO date string
 * (YYYY-MM-DD) or null.
 */
function toBroaderMenuDate(v: string): string | null {
  if (isBlankCell(v)) return null;

  // Excel serial (days since 1899-12-30), bounded to a sane range so a stray
  // numeric code can't be mistaken for a date.
  const serial = Number(v);
  if (Number.isFinite(serial) && serial > 20000 && serial < 80000) {
    return new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10);
  }

  const dmy = v.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (dmy) {
    const dt = new Date(Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])));
    return Number.isNaN(dt.getTime()) ? null : dt.toISOString().slice(0, 10);
  }

  const parsed = new Date(v);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

/** Postgres type per column kind, used to build the jsonb_to_recordset list. */
const BROADER_MENU_PG_TYPE: Record<BroaderMenuColumn['type'], string> = {
  text: 'text',
  int: 'integer',
  decimal: 'numeric',
  date: 'date',
};

/**
 * GET /api/admin/broader-menu/status
 */
export const getBroaderMenuStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<
      { total: bigint; majCats: bigint; subCats: bigint; active: bigint; lastUpload: Date | null }[]
    >`
      SELECT COUNT(*)::bigint                                 AS total,
             COUNT(DISTINCT maj_cat_cd)::bigint               AS "majCats",
             COUNT(DISTINCT sub_cat_cd)::bigint               AS "subCats",
             COUNT(*) FILTER (WHERE mc_stat = 'ACT')::bigint  AS active,
             MAX(uploaded_at)                                 AS "lastUpload"
      FROM broader_menu
    `;
    const r = rows[0];
    res.json({
      success: true,
      data: {
        total: Number(r?.total ?? 0),
        majCats: Number(r?.majCats ?? 0),
        subCats: Number(r?.subCats ?? 0),
        active: Number(r?.active ?? 0),
        lastUpload: r?.lastUpload ?? null,
      },
    });
  } catch (error: any) {
    console.error('[BroaderMenu] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/broader-menu/template
 */
export const downloadBroaderMenuTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('BM-H');

    const lastCol = ws.getColumn(BROADER_MENU_COLUMNS.length).letter;

    ws.mergeCells(`A1:${lastCol}1`);
    const titleCell = ws.getCell('A1');
    titleCell.value = 'BROADER MENU UPLOAD (BM-H)';
    titleCell.font = { bold: true, size: 13 };
    titleCell.alignment = { horizontal: 'center' };
    ws.getRow(1).height = 22;

    ws.addRow([]);

    // Row 3 — headers, the same row the source workbook uses.
    const headerRow = ws.addRow(BROADER_MENU_COLUMNS.map((c) => c.header));
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center', wrapText: true };
    });

    ws.addRow([]);

    // Row 5 — sample rows.
    ws.addRow([1, 111030101, 'APP', 'MENS', 'MU', 11103, 'M_PW_SHIRT_FS', 1110301, 'M_PW_SHIRT_FS', 'M_PW_SHIRT_FS',
      'A', 'ACT', 'ACT', 'ACT', 'Y', 'ACT', 0, 0, 0, 80, 16, 80, 80, 64, 0, 0, 0, null, null, 'NOR', null,
      null, null, null, null, null, null, '2025-01-22', 'NEW MC', 'ACT', null, null, null, 'MILD']);
    ws.addRow([2, 111060101, 'APP', 'MENS', 'MU', 11106, 'M_KURTA_FS', 1110601, 'M_KURTA_FS', 'M_KURTA_FS',
      'A', 'ACT', 'ACT', 'ACT', 'Y', 'ACT', 9, 3, 2, 80, 20, 96, 40, 40, 96, 128, 361, null, null, 'NOR', null,
      null, null, null, null, null, null, '2025-01-22', 'RENAMED', null, null, null, null, null]);

    ws.columns = BROADER_MENU_COLUMNS.map((c) => ({ width: c.width ?? 16 }));

    ws.addRow([]);
    const noteRow = ws.addRow([
      'NOTE: Headers in Row 3, data from Row 5. Columns are matched BY HEADER NAME, so extra columns '
      + '(such as the per-store density block in the original workbook) can be left in place — they are ignored. '
      + 'MC CD is required and is the key: a row whose MC CD already exists is updated, otherwise it is inserted. '
      + 'Use "-" or leave a cell blank for no value.',
    ]);
    ws.mergeCells(`A${noteRow.number}:${lastCol}${noteRow.number}`);
    noteRow.getCell(1).font = { italic: true, size: 10 };
    noteRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="BROADER_MENU_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[BroaderMenu] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/broader-menu/upload
 * Accepts the Broader Menu workbook (sheet "BM-H", or the first sheet).
 * Columns are located by header name, so the original 138-column file works
 * as-is. Rows are keyed on MC CD — an existing code is updated, a new one is
 * inserted, and an upload never deletes anything.
 */
export const uploadBroaderMenu = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.getWorksheet('BM-H') ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }

    const cell = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      if (v instanceof Date) return v.toISOString().slice(0, 10);
      return v == null ? '' : String(v).trim();
    };

    // Locate the header row rather than trusting a fixed row number: the source
    // workbook has two decorative rows above it and a store-code row below it.
    const mcCdKey = normalizeHeader('MC CD');
    const mcDescKey = normalizeHeader('MC_DESC');
    let headerRowNum = -1;
    for (let r = 1; r <= Math.min(15, ws.rowCount); r++) {
      const keys = new Set<string>();
      for (let c = 1; c <= ws.columnCount; c++) keys.add(normalizeHeader(cell(ws.getRow(r), c)));
      if (keys.has(mcCdKey) && keys.has(mcDescKey)) { headerRowNum = r; break; }
    }
    if (headerRowNum === -1) {
      res.status(400).json({
        success: false,
        error: 'Could not find the header row — expected a row containing both "MC CD" and "MC_DESC".',
      });
      return;
    }

    // Header name -> sheet column. First occurrence wins, so the populated
    // "REMARKS" is used rather than the empty duplicate further right.
    const headerToCol = new Map<string, number>();
    for (let c = 1; c <= ws.columnCount; c++) {
      const key = normalizeHeader(cell(ws.getRow(headerRowNum), c));
      if (key && !headerToCol.has(key)) headerToCol.set(key, c);
    }

    const colIndex = BROADER_MENU_COLUMNS.map((c) => headerToCol.get(normalizeHeader(c.header)) ?? -1);
    const missing = BROADER_MENU_COLUMNS.filter((_, i) => colIndex[i] === -1).map((c) => c.header);

    const mcCdCol = colIndex[BROADER_MENU_COLUMNS.findIndex((c) => c.column === 'mc_cd')];
    if (mcCdCol === -1) {
      res.status(400).json({ success: false, error: 'The "MC CD" column is required but was not found.' });
      return;
    }

    // Columns we don't mirror (the per-store density block, mostly). Any
    // non-zero number in them is counted so a file that starts carrying real
    // store densities doesn't lose them without anyone noticing.
    const mappedCols = new Set(colIndex.filter((c) => c > 0));

    const rowsByKey = new Map<number, Record<string, any>>();
    let skipped = 0;
    let truncated = 0;
    let duplicates = 0;
    let unmappedValues = 0;

    for (let r = headerRowNum + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);

      const mcCd = toBroaderMenuInt(cell(row, mcCdCol));
      // Skips the store-code sub-header, blank spacers and the trailing note.
      if (mcCd === null) { skipped++; continue; }

      const record: Record<string, any> = {};
      BROADER_MENU_COLUMNS.forEach((c, i) => {
        if (colIndex[i] === -1) { record[c.column] = null; return; }
        const raw = cell(row, colIndex[i]);

        if (c.type === 'int') { record[c.column] = toBroaderMenuInt(raw); return; }
        if (c.type === 'decimal') { record[c.column] = toBroaderMenuDecimal(raw); return; }
        if (c.type === 'date') { record[c.column] = toBroaderMenuDate(raw); return; }

        let v: string | null = isBlankCell(raw) ? null : raw;
        if (v && c.maxLength && v.length > c.maxLength) {
          v = v.slice(0, c.maxLength);
          truncated++;
        }
        record[c.column] = v;
      });

      for (let c = 1; c <= ws.columnCount; c++) {
        if (mappedCols.has(c)) continue;
        const n = Number(cell(row, c));
        if (Number.isFinite(n) && n !== 0) unmappedValues++;
      }

      if (rowsByKey.has(mcCd)) duplicates++;
      rowsByKey.set(mcCd, record); // last row for an MC CD wins
    }

    const rows = Array.from(rowsByKey.values());
    const total = rows.length;
    if (total === 0) {
      res.status(400).json({ success: false, error: 'No data rows with a numeric MC CD were found in the sheet.' });
      return;
    }

    // The SET / INSERT / recordset lists are generated from BROADER_MENU_COLUMNS
    // so 40-odd columns can't drift out of sync across the three of them.
    const dataColumns = BROADER_MENU_COLUMNS.filter((c) => c.column !== 'mc_cd');
    const recordsetSql = Prisma.raw(
      BROADER_MENU_COLUMNS.map((c) => `"${c.column}" ${BROADER_MENU_PG_TYPE[c.type]}`).join(', ')
    );
    const setSql = Prisma.raw(dataColumns.map((c) => `"${c.column}" = v."${c.column}"`).join(', '));
    const insertColsSql = Prisma.raw(BROADER_MENU_COLUMNS.map((c) => `"${c.column}"`).join(', '));
    const insertValsSql = Prisma.raw(BROADER_MENU_COLUMNS.map((c) => `v."${c.column}"`).join(', '));

    const BATCH = 1000;
    let updated = 0;
    let inserted = 0;

    console.log(`[BroaderMenu] Upserting ${total} rows in batches of ${BATCH}...`);

    await prisma.$transaction(async (tx) => {
      const mcCds = rows.map((r) => r.mc_cd as number);
      const existing = await tx.$queryRaw<{ mc_cd: number }[]>`
        SELECT mc_cd FROM broader_menu WHERE mc_cd = ANY(${mcCds}::int[])
      `;
      const existingKeys = new Set(existing.map((e) => e.mc_cd));

      const toUpdate = rows.filter((r) => existingKeys.has(r.mc_cd));
      const toInsert = rows.filter((r) => !existingKeys.has(r.mc_cd));

      for (let i = 0; i < toUpdate.length; i += BATCH) {
        const batch = JSON.stringify(toUpdate.slice(i, i + BATCH));
        const affected = await tx.$executeRaw`
          UPDATE broader_menu AS b
          SET ${setSql}, updated_at = NOW()
          FROM jsonb_to_recordset(${batch}::jsonb) AS v(${recordsetSql})
          WHERE b.mc_cd = v."mc_cd"
        `;
        updated += Number(affected);
      }

      for (let i = 0; i < toInsert.length; i += BATCH) {
        const batch = JSON.stringify(toInsert.slice(i, i + BATCH));
        const affected = await tx.$executeRaw`
          INSERT INTO broader_menu (${insertColsSql}, uploaded_at, updated_at)
          SELECT ${insertValsSql}, NOW(), NOW()
          FROM jsonb_to_recordset(${batch}::jsonb) AS v(${recordsetSql})
        `;
        inserted += Number(affected);
      }
    }, { timeout: 5 * 60 * 1000 });

    const warnings: string[] = [];
    if (missing.length > 0) warnings.push(`${missing.length} column(s) were not found in the sheet and were left empty: ${missing.join(', ')}.`);
    if (truncated > 0) warnings.push(`${truncated} value(s) exceeded a column's length limit and were truncated.`);
    if (duplicates > 0) warnings.push(`${duplicates} duplicate MC CD row(s) were found — the last one for each code was used.`);
    if (unmappedValues > 0) warnings.push(`${unmappedValues} non-zero value(s) sat in columns this table does not mirror (such as the per-store density block) and were not imported.`);

    console.log(`[BroaderMenu] Done — ${inserted} inserted, ${updated} updated, ${skipped} skipped.`);

    res.json({
      success: true,
      message: `Broader Menu uploaded. Inserted ${inserted}, updated ${updated} rows.`
        + (warnings.length > 0 ? ` ${warnings.join(' ')}` : ''),
      data: {
        uploadedAt: new Date().toISOString(),
        fileName: req.file.originalname,
        sheet: ws.name,
        headerRow: headerRowNum,
        total, inserted, updated, skipped, truncated, duplicates, unmappedValues,
        missingColumns: missing,
      },
    });
  } catch (error: any) {
    console.error('[BroaderMenu] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ═══════════════════════════════════════════════════════
// EXPENSE TABLE DETAIL VIEWS (Phase 1 — generic read-only browse)
//
// Backs the "View Data" link on each Expense-page upload box: a plain
// SELECT * (paginated / searchable / sortable) over the table that box
// writes to. `tableKey` is always resolved against EXPENSE_TABLE_REGISTRY
// below — it never reaches raw SQL directly, and `sortBy` is validated
// against that entry's known column list before being used to build an
// ORDER BY clause — so neither can be used to inject arbitrary SQL.
// ═══════════════════════════════════════════════════════

/** $queryRaw returns JS `bigint` for Postgres bigint/int8/serial8 columns, which JSON.stringify can't
 * handle — convert any bigint to a number before sending the response. */
export function serializeBigInts<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)));
}

export type ExpenseTableColumn = {
  key: string;
  label: string;
  editable?: boolean;
  /** Display hints only — mirrored in Frontend/src/features/admin/config/expenseTables.ts
   * for rendering; unused by this file's search/sort/editable-allowlist logic. */
  type?: 'date' | 'boolean';
  align?: 'left' | 'right' | 'center';
  /** Longest text the DB column takes — checked when rows are bulk-added. */
  maxLength?: number;
};

/** Which change-request operations a table accepts, beyond editing a field.
 * Off by default: a table is only opened up to whole-row add/delete once its
 * insert has no required context the grid can't supply (hierarchy rows, for
 * instance, need a parent sub-department, and staging tables are overwritten
 * by their own sync). Mirrored in Frontend/src/features/admin/config/expenseTables.ts. */
export interface ExpenseTableCapabilities {
  /** Allow "Add Row" change requests. */
  allowCreate?: boolean;
  /** Allow ONLY bulk-add requests ("Copy major category") even when single
   * "Add Row" is off — e.g. Mandatory Grid (2026-11-23). */
  allowBulkAdd?: boolean;
  /** Allow ONLY bulk-delete requests ("Delete major category") even when
   * single "Delete Row" is off — e.g. Mandatory Grid (2026-11-24). */
  allowBulkDelete?: boolean;
  /** Allow "Delete Row" change requests. */
  allowDelete?: boolean;
  /** Editable column keys that must be non-empty on a CREATE. */
  requiredOnCreate?: string[];
  /** Columns that together may appear only once in the table (its DB unique
   * key). A bulk add leaves out rows that match on these alone; without it a
   * row counts as existing only when every editable column matches. */
  uniqueKeys?: string[];
}

export interface RawExpenseTableConfig extends ExpenseTableCapabilities {
  kind: 'raw';
  tableName: string;
  idColumn: string;
  columns: ExpenseTableColumn[];
  searchColumns: string[];
  displayColumns: string[];
  defaultSort: { column: string; dir: 'asc' | 'desc' };
}

export interface PrismaExpenseTableConfig extends ExpenseTableCapabilities {
  kind: 'prisma';
  delegateName: string;
  idColumn: string;
  /** true when the Prisma model's id field is an Int (autoincrement) rather than a uuid string. */
  idIsNumeric?: boolean;
  /**
   * Always-on filter for this table — ANDed into every read (rows, counts and
   * the column filter dropdowns). Use it when the table holds rows the master
   * view is not meant to expose at all, rather than rows a user could filter to.
   */
  baseWhere?: Record<string, unknown>;
  columns: ExpenseTableColumn[];
  searchColumns: string[];
  displayColumns: string[];
  defaultSort: { field: string; dir: 'asc' | 'desc' };
}

export interface HierarchyExpenseTableConfig extends ExpenseTableCapabilities {
  kind: 'hierarchy';
  idColumn: string;
  columns: ExpenseTableColumn[];
  searchColumns: string[];
  displayColumns: string[];
  defaultSort: { column: string; dir: 'asc' | 'desc' };
}

export type ExpenseTableConfig = RawExpenseTableConfig | PrismaExpenseTableConfig | HierarchyExpenseTableConfig;

export const EXPENSE_TABLE_REGISTRY: Record<string, ExpenseTableConfig> = {
  'major-category-grid': {
    kind: 'raw',
    tableName: 'maj_cat_grid_values',
    idColumn: 'id',
    // Same reasoning as national-grid: this is a catalogue (which attribute
    // values are valid for which major category), so new entries have to be
    // addable one at a time, and stale ones removable, not just replaceable
    // via a full re-upload.
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['major_category', 'attribute_name', 'value'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'major_category', label: 'Major Category' },
      { key: 'attribute_name', label: 'Attribute Name' },
      { key: 'value', label: 'Value' },
      // Contribution % — never editable through the generic row edit: Bgt /
      // Pd go through their own block workflow (gridContributionController),
      // Auto will flow from Snowflake planning.
      { key: 'bgt_cont_pct', label: 'Bgt Cont%', editable: false, align: 'right' },
      { key: 'pd_cont_pct', label: 'Pd Cont%', editable: false, align: 'right' },
      { key: 'auto_cont_pct', label: 'Auto Cont%', editable: false, align: 'right' },
      { key: 'uploaded_at', label: 'Uploaded At', editable: false },
    ],
    searchColumns: ['major_category', 'attribute_name', 'value'],
    displayColumns: ['major_category', 'attribute_name', 'value'],
    defaultSort: { column: 'id', dir: 'desc' },
  },
  'size-master': {
    kind: 'raw',
    tableName: 'maj_cat_sizes',
    idColumn: 'id',
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['division', 'sub_division', 'major_category', 'size'],
    // One row per size: a bulk add with another MC Code must not create a second one.
    uniqueKeys: ['major_category', 'size'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'division', label: 'Division' },
      { key: 'sub_division', label: 'Sub Division' },
      { key: 'mc_code', label: 'MC Code' },
      { key: 'major_category', label: 'Major Category' },
      { key: 'size', label: 'Size' },
      { key: 'status', label: 'Status' },
      { key: 'created_at', label: 'Created At', editable: false },
    ],
    searchColumns: ['division', 'sub_division', 'mc_code', 'major_category', 'size', 'status'],
    displayColumns: ['major_category', 'size'],
    defaultSort: { column: 'id', dir: 'desc' },
  },
  'gm-size-master': {
    kind: 'raw',
    tableName: 'gm_size_master',
    idColumn: 'id',
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['maj_cat', 'size'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'seg', label: 'Segment' },
      { key: 'div', label: 'Division' },
      { key: 'sub_div', label: 'Sub Division' },
      { key: 'maj_cat', label: 'Major Category' },
      { key: 'status', label: 'Status' },
      { key: 'size', label: 'Size' },
      { key: 'created_at', label: 'Created At', editable: false },
    ],
    searchColumns: ['seg', 'div', 'sub_div', 'maj_cat', 'status', 'size'],
    displayColumns: ['maj_cat', 'size'],
    defaultSort: { column: 'id', dir: 'desc' },
  },
  // GM masters on the Expense Data page, GM section (2026-11-24).
  'gm-major-category-details': {
    kind: 'raw',
    tableName: 'gm_major_category_details',
    idColumn: 'id',
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['div', 'sub_div', 'maj_cat_nm'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'seg', label: 'Segment' },
      { key: 'div', label: 'Division' },
      { key: 'sub_div', label: 'Sub Division' },
      { key: 'maj_cat_nm', label: 'Major Category' },
      { key: 'mc_cd', label: 'MC Code' },
      { key: 'maj_cat_desc', label: 'MC Description' },
      { key: 'mj_status', label: 'MJ Status' },
      { key: 'archetype', label: 'Archetype' },
      { key: 'archetype_nm', label: 'Archetype Name' },
      { key: 'family_code', label: 'Family Code' },
      { key: 'family_name', label: 'Family Name' },
      { key: 'status', label: 'Status' },
      { key: 'hsn_cd', label: 'HSN Code' },
      { key: 'created_at', label: 'Created At', editable: false },
    ],
    searchColumns: ['seg', 'div', 'sub_div', 'maj_cat_nm', 'mc_cd', 'maj_cat_desc', 'archetype_nm', 'family_code', 'family_name', 'hsn_cd'],
    displayColumns: ['maj_cat_nm', 'family_code'],
    defaultSort: { column: 'id', dir: 'desc' },
  },
  'gm-major-category-grid-values': {
    kind: 'raw',
    tableName: 'gm_major_category_grid_values',
    idColumn: 'id',
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['maj_cat_nm', 'family_code', 'grid_val'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'seg', label: 'Segment' },
      { key: 'div', label: 'Division' },
      { key: 'sub_div', label: 'Sub Division' },
      { key: 'maj_cat_nm', label: 'Major Category' },
      { key: 'family_code', label: 'Family Code' },
      { key: 'family_name', label: 'Family Name' },
      { key: 'mandatory', label: 'Mandatory' },
      { key: 'grid_val', label: 'Grid Value' },
      { key: 'uom', label: 'UOM' },
      { key: 'status', label: 'Status' },
      { key: 'created_at', label: 'Created At', editable: false },
    ],
    searchColumns: ['seg', 'div', 'sub_div', 'maj_cat_nm', 'family_code', 'family_name', 'grid_val', 'uom', 'status'],
    displayColumns: ['maj_cat_nm', 'family_code', 'grid_val'],
    defaultSort: { column: 'id', dir: 'desc' },
  },
  'gm-article-description-format': {
    kind: 'raw',
    tableName: 'gm_article_description_formate',
    idColumn: 'id',
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['key', 'archetype_nm', 'desc_seq', 'family_code', 'family_name'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'key', label: 'Key' },
      { key: 'archetype_nm', label: 'Archetype Name' },
      { key: 'desc_seq', label: 'Desc Seq' },
      { key: 'family_code', label: 'Family Code' },
      { key: 'family_name', label: 'Family Name' },
      { key: 'created_at', label: 'Created At', editable: false },
      { key: 'updated_at', label: 'Updated At', editable: false },
    ],
    searchColumns: ['key', 'archetype_nm', 'desc_seq', 'family_code', 'family_name'],
    displayColumns: ['archetype_nm', 'family_code', 'desc_seq'],
    defaultSort: { column: 'id', dir: 'desc' },
  },
  'color-master': {
    kind: 'raw',
    tableName: 'color_master',
    idColumn: 'id',
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'father_color', label: 'Father Color' },
      { key: 'child_color', label: 'Child Color' },
      { key: 'sap_create_old', label: 'SAP Code' },
    ],
    searchColumns: ['father_color', 'child_color', 'sap_create_old'],
    displayColumns: ['father_color', 'child_color'],
    defaultSort: { column: 'id', dir: 'desc' },
  },
  'mandatory-grid': {
    kind: 'raw',
    tableName: 'maj_cat_mandatory_grid',
    idColumn: 'id',
    // No single "Add Row", but a whole major category can be copied from
    // another one (bulk add) — 2026-11-23.
    allowBulkAdd: true,
    allowBulkDelete: true,
    requiredOnCreate: ['major_category', 'sap_key'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'major_category', label: 'Major Category' },
      { key: 'div', label: 'Division' },
      { key: 'sub_div', label: 'Sub Division' },
      { key: 'sap_key', label: 'SAP Key' },
      { key: 'label', label: 'Label' },
      { key: 'is_active', label: 'Active' },
      { key: 'uploaded_at', label: 'Uploaded At', editable: false },
    ],
    searchColumns: ['major_category', 'div', 'sub_div', 'sap_key', 'label'],
    displayColumns: ['major_category', 'sap_key'],
    defaultSort: { column: 'id', dir: 'desc' },
  },
  'fabric-main-mvgr-mapping': {
    kind: 'raw',
    tableName: 'm_fabric_main_mvgr_mapping',
    idColumn: 'id',
    // Small master (MVGR-1 -> MVGR-2 codes), mainly re-uploaded from Excel on
    // the Admin -> Expenses page; row add/delete kept for one-off fixes.
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['mvgr1', 'mvgr2'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'mvgr1', label: 'MVGR-1' },
      { key: 'mvgr1_full_form', label: 'MVGR-1 Full Form' },
      { key: 'mvgr2', label: 'MVGR-2' },
      { key: 'mvgr2_full_form', label: 'MVGR-2 Full Form' },
      { key: 'created_at', label: 'Created At', editable: false },
      { key: 'updated_at', label: 'Updated At', editable: false },
    ],
    searchColumns: ['mvgr1', 'mvgr1_full_form', 'mvgr2', 'mvgr2_full_form'],
    displayColumns: ['mvgr1', 'mvgr2'],
    defaultSort: { column: 'id', dir: 'asc' },
  },
  'segment-master': {
    kind: 'raw',
    tableName: 'maj_cat_segment',
    idColumn: 'id',
    // Whole-row add/delete is open here, same as national-grid: price
    // segments are maintained row-by-row as major categories are added or
    // re-banded, so an admin shouldn't need a full Excel re-upload just to
    // add or retire one segment.
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['sub_division', 'major_category', 'segment_type'],
    // One row per segment: a bulk add with another Min / Max must not create a second one.
    uniqueKeys: ['major_category', 'segment_type'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'sub_division', label: 'Sub Division' },
      { key: 'major_category', label: 'Major Category' },
      { key: 'segment_type', label: 'Segment Type' },
      { key: 'min', label: 'Min' },
      { key: 'max', label: 'Max' },
      { key: 'created_at', label: 'Created At', editable: false },
      { key: 'updated_at', label: 'Updated At', editable: false },
    ],
    searchColumns: ['sub_division', 'major_category', 'segment_type'],
    displayColumns: ['major_category', 'segment_type'],
    defaultSort: { column: 'id', dir: 'desc' },
  },
  'body-fabric-consumption': {
    kind: 'raw',
    tableName: 'body_fabric_consumption',
    idColumn: 'id',
    // Same reasoning as segment-master/cmp-cost-master: maintained mainly via
    // the Excel re-upload on the Admin -> Expenses page, but row-by-row
    // add/delete stays available for one-off fixes between re-uploads.
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['major_category', 'fab_width'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'division', label: 'Division' },
      { key: 'sub_division', label: 'Sub Division' },
      { key: 'major_category', label: 'Major Category' },
      { key: 'fab_width', label: 'Fab Width', align: 'right' },
      { key: 'fab_consumption', label: 'Fab Consumption', align: 'right' },
      { key: 'gsm', label: 'GSM', align: 'right' },
      { key: 'created_at', label: 'Created At', editable: false },
    ],
    searchColumns: ['division', 'sub_division', 'major_category'],
    displayColumns: ['major_category', 'fab_width'],
    defaultSort: { column: 'id', dir: 'desc' },
  },
  'fabric-article-data': {
    kind: 'prisma',
    delegateName: 'fabricArticleData',
    idColumn: 'id',
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'fabricArticleNumber', label: 'Fabric Article No.' },
      { key: 'fabricArticleDescription', label: 'Description' },
      { key: 'fabricArticleType', label: 'Article Type', editable: false },
      { key: 'division', label: 'Division' },
      { key: 'subDivision', label: 'Sub Division' },
      { key: 'majorCategory', label: 'Major Category' },
      { key: 'vendorName', label: 'Vendor Name' },
      { key: 'vendorCode', label: 'Vendor Code' },
      { key: 'fabricRate', label: 'Fabric Rate' },
      { key: 'mFabDiv', label: 'Fab Div' },
      { key: 'mYarn', label: 'Yarn' },
      { key: 'mFabMainMvgr1', label: 'Fab Main MVGR 1' },
      { key: 'mFabMainMvgr2', label: 'Fab Main MVGR 2' },
      { key: 'mConstruction', label: 'Construction' },
      { key: 'mOunz', label: 'Ounz' },
      { key: 'mWidth', label: 'Width' },
      { key: 'mWeave01', label: 'Weave 1' },
      { key: 'mWeave02', label: 'Weave 2' },
      { key: 'mCount', label: 'Count' },
      { key: 'mComposition', label: 'Composition' },
      { key: 'mFinish', label: 'Finish' },
      { key: 'mGsm', label: 'GSM' },
      { key: 'mLycra', label: 'Lycra' },
      { key: 'approvalStatus', label: 'Approval Status', editable: false },
      { key: 'approvedAt', label: 'Approved At', type: 'date', editable: false },
      { key: 'approvedBy', label: 'Approved By (User ID)', editable: false },
      { key: 'sapSyncStatus', label: 'SAP Sync Status', editable: false },
      { key: 'sapSyncMessage', label: 'SAP Sync Message', editable: false },
      { key: 'userName', label: 'Uploaded By', editable: false },
      { key: 'createdAt', label: 'Created At', type: 'date', editable: false },
      { key: 'updatedAt', label: 'Updated At', type: 'date', editable: false },
    ],
    searchColumns: ['fabricArticleNumber', 'fabricArticleDescription', 'division', 'subDivision', 'majorCategory', 'vendorName', 'vendorCode', 'userName'],
    displayColumns: ['fabricArticleNumber', 'fabricArticleDescription'],
    defaultSort: { field: 'createdAt', dir: 'desc' },
  },
  'fabric-article-master': {
    kind: 'prisma',
    delegateName: 'fabricArticleMaster',
    idColumn: 'id',
    idIsNumeric: true,
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'seg', label: 'Segment' },
      { key: 'div', label: 'Division' },
      { key: 'subDiv', label: 'Sub Division' },
      { key: 'majCat', label: 'Major Category' },
      { key: 'mcCode', label: 'MC Code' },
      { key: 'mcDes', label: 'MC Description' },
      { key: 'status', label: 'Status' },
      { key: 'hsnCd', label: 'HSN Code' },
      { key: 'artType', label: 'Article Type' },
      { key: 'createdAt', label: 'Created At', type: 'date', editable: false },
      { key: 'updatedAt', label: 'Updated At', type: 'date', editable: false },
    ],
    searchColumns: ['seg', 'div', 'subDiv', 'majCat', 'mcCode', 'mcDes', 'status', 'hsnCd', 'artType'],
    displayColumns: ['majCat', 'mcCode', 'mcDes'],
    defaultSort: { field: 'createdAt', dir: 'desc' },
  },
  'fabric-grid-values': {
    kind: 'prisma',
    delegateName: 'fabricMajCatGridValue',
    idColumn: 'id',
    idIsNumeric: true,
    // "Add New Attributes Values" (2026-12-29) — new codes per attribute.
    allowCreate: true,
    requiredOnCreate: ['characteristic', 'code', 'fullForm'],
    uniqueKeys: ['characteristic', 'code'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'characteristic', label: 'Characteristic', maxLength: 50 },
      { key: 'code', label: 'Code', maxLength: 100 },
      { key: 'fullForm', label: 'Full Form', maxLength: 500 },
      { key: 'createdAt', label: 'Created At', type: 'date', editable: false },
      { key: 'updatedAt', label: 'Updated At', type: 'date', editable: false },
    ],
    searchColumns: ['characteristic', 'code', 'fullForm'],
    displayColumns: ['characteristic', 'code', 'fullForm'],
    defaultSort: { field: 'characteristic', dir: 'asc' },
  },
  'national-grid': {
    kind: 'prisma',
    delegateName: 'nationalGridMaster',
    idColumn: 'id',
    idIsNumeric: true,
    // Whole-row add/delete is open here: national_grid_master is the catalogue
    // of legal attribute codes, so new codes have to be addable one at a time
    // (not just via a full Excel re-upload) and retired ones removable.
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['attributeName', 'code'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'attributeName', label: 'Attribute Name' },
      { key: 'code', label: 'Code' },
      { key: 'fullForm', label: 'Full Form' },
      { key: 'isActive', label: 'Active' },
      { key: 'createdAt', label: 'Created At', type: 'date', editable: false },
    ],
    searchColumns: ['attributeName', 'code', 'fullForm'],
    displayColumns: ['attributeName', 'code'],
    defaultSort: { field: 'createdAt', dir: 'desc' },
  },
  'broader-menu': {
    kind: 'prisma',
    delegateName: 'broaderMenu',
    idColumn: 'id',
    idIsNumeric: true,
    // The Broader Menu is maintained row-by-row as MCs are opened, renamed and
    // retired, so whole-row add/delete is open here alongside field edits.
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['mcCd', 'mcDesc'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'sn', label: 'SN', align: 'right' },
      { key: 'mcCd', label: 'MC CD', align: 'right' },
      { key: 'seg', label: 'Segment' },
      { key: 'div', label: 'Division' },
      { key: 'subDiv', label: 'Sub Division' },
      { key: 'majCatCd', label: 'Maj Cat Code', align: 'right' },
      { key: 'majCatNm', label: 'Major Category' },
      { key: 'subCatCd', label: 'Sub Cat Code', align: 'right' },
      { key: 'subCatDesc', label: 'Sub Category' },
      { key: 'mcDesc', label: 'MC Description' },
      { key: 'ssn', label: 'Season' },
      { key: 'mcStat', label: 'MC Status' },
      { key: 'subCatStat', label: 'Sub Cat Status' },
      { key: 'majCatStat', label: 'Maj Cat Status' },
      { key: 'sizeApplicable', label: 'Size Applicable' },
      { key: 'divStat', label: 'Division Status' },
      { key: 'mcPkSz', label: 'MC Pack Size', align: 'right' },
      { key: 'subCatPkSz', label: 'Sub Cat Pack Size', align: 'right' },
      { key: 'noOfOptions', label: 'No. of Options', align: 'right' },
      { key: 'avgDensity', label: 'Avg Density', align: 'right' },
      { key: 'accDensity', label: 'Acc Density', align: 'right' },
      { key: 'wgDensity', label: 'WG/7FT Density', align: 'right' },
      { key: 'fg46FtDensity', label: 'FG-4.6FT Density', align: 'right' },
      { key: 'fg5FtDensity', label: 'FG-5FT Density', align: 'right' },
      { key: 'fg4ADensity', label: 'FG-4A Density', align: 'right' },
      { key: 'fg8ADensity', label: 'FG-8A Density', align: 'right' },
      { key: 'acp', label: 'ACP', align: 'right' },
      { key: 'oldDensity', label: 'Old Density', align: 'right' },
      { key: 'seq', label: 'Seq', align: 'right' },
      { key: 'mjCatTyp', label: 'Maj Cat Type' },
      { key: 'fixtr', label: 'Fixture' },
      { key: 'newMcCd', label: 'New MC CD', align: 'right' },
      { key: 'newMcDesc', label: 'New MC Description' },
      { key: 'oldMcDesc', label: 'Old MC Description' },
      { key: 'oldSubCatCd', label: 'Old Sub Cat Code', align: 'right' },
      { key: 'oldSubCatDesc', label: 'Old Sub Category' },
      { key: 'legacyMcDesc', label: 'Legacy MC Description' },
      { key: 'effectiveDate', label: 'Effective Date', type: 'date' },
      { key: 'remarks', label: 'Remarks' },
      { key: 'gmStatus', label: 'GM Status' },
      { key: 'currentMcStatus', label: 'Current MC Status' },
      { key: 'fullMcName', label: 'Full MC Name' },
      { key: 'winterStatus', label: 'Winter Status' },
      { key: 'uploadedAt', label: 'Uploaded At', type: 'date', editable: false },
      { key: 'updatedAt', label: 'Updated At', type: 'date', editable: false },
    ],
    searchColumns: ['seg', 'div', 'subDiv', 'majCatNm', 'subCatDesc', 'mcDesc', 'remarks'],
    displayColumns: ['mcCd', 'mcDesc'],
    defaultSort: { field: 'mcCd', dir: 'asc' },
  },
  'body-article-data': {
    kind: 'prisma',
    delegateName: 'bodyArticleData',
    idColumn: 'id',
    // Master view and its export cover created body articles only — the ones
    // SAP has assigned a number to. Rows still sitting in the New Articles tab
    // (PENDING/REJECTED, often with no body article number yet) are working
    // state, not master data, so they never surface here.
    // Bulk-uploaded rows are the exception: they are master data entered by
    // hand rather than produced by the approver flow, so they carry no approval
    // of their own and would otherwise be invisible here entirely.
    baseWhere: { OR: [{ approvalStatus: 'APPROVED' }, { bodyArticleType: 'UPLOADER' }] },
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'bodyArticleNumber', label: 'Body Article No.' },
      { key: 'bodyArticleDescription', label: 'Description' },
      { key: 'bodyArticleType', label: 'Article Type', editable: false },
      { key: 'division', label: 'Division' },
      { key: 'subDivision', label: 'Sub Division' },
      { key: 'majorCategory', label: 'Major Category' },
      { key: 'mcCode', label: 'MC Code' },
      { key: 'articleNumber', label: 'Article Number' },
      { key: 'flatId', label: 'Flat ID', editable: false },
      { key: 'vendorName', label: 'Vendor Name' },
      { key: 'vendorCode', label: 'Vendor Code' },
      { key: 'season', label: 'Season' },
      { key: 'year', label: 'Year' },
      { key: 'hsnTaxCode', label: 'HSN Tax Code' },
      { key: 'mCollarType', label: 'Collar Type' },
      { key: 'mCollarStyle', label: 'Collar Style' },
      { key: 'mNeckType', label: 'Neck Type' },
      { key: 'mNeckStyle', label: 'Neck Style' },
      { key: 'mPlacket', label: 'Placket' },
      { key: 'mBltType', label: 'Belt Type' },
      { key: 'mBltStyle', label: 'Belt Style' },
      { key: 'mSleevesMainStyle', label: 'Sleeves Main Style' },
      { key: 'mSleeveFold', label: 'Sleeve Fold' },
      { key: 'mBtmFold', label: 'Bottom Fold' },
      { key: 'mNoOfPocket', label: 'No. of Pockets' },
      { key: 'mPocket', label: 'Pocket' },
      { key: 'mExtraPocket', label: 'Extra Pocket' },
      { key: 'mFit', label: 'Fit' },
      { key: 'mBodyStyle', label: 'Body Style' },
      { key: 'mLength', label: 'Length' },
      { key: 'mSet', label: 'Set' },
      { key: 'width', label: 'Width', align: 'right' },
      { key: 'approvalStatus', label: 'Approval Status', editable: false },
      { key: 'approvedAt', label: 'Approved At', type: 'date', editable: false },
      { key: 'approvedBy', label: 'Approved By (User ID)', editable: false },
      { key: 'sapSyncStatus', label: 'SAP Sync Status', editable: false },
      { key: 'sapSyncMessage', label: 'SAP Sync Message', editable: false },
      { key: 'userName', label: 'Uploaded By', editable: false },
      { key: 'createdAt', label: 'Created At', type: 'date', editable: false },
      { key: 'updatedAt', label: 'Updated At', type: 'date', editable: false },
    ],
    searchColumns: ['bodyArticleNumber', 'bodyArticleDescription', 'division', 'subDivision', 'majorCategory', 'mcCode', 'articleNumber', 'vendorName', 'userName'],
    displayColumns: ['bodyArticleNumber', 'bodyArticleDescription'],
    defaultSort: { field: 'createdAt', dir: 'desc' },
  },
  'precise-fabric-article-data': {
    kind: 'raw',
    tableName: 'precise_fabric_article_data',
    idColumn: 'id',
    columns: [
      { key: 'id',                         label: 'ID',                      editable: false },
      { key: 'fabric_article_number',      label: 'Fabric Article Number',   editable: false },
      { key: 'fabric_article_description', label: 'Description',             editable: false },
      { key: 'division',                   label: 'Division',                editable: false },
      { key: 'sub_division',               label: 'Sub Division',            editable: false },
      { key: 'major_category',             label: 'Major Category',          editable: false },
      { key: 'vendor_name',                label: 'Vendor Name',             editable: false },
      { key: 'vendor_code',                label: 'Vendor Code',             editable: false },
      { key: 'fabric_rate',                label: 'Fabric Rate',             editable: false, align: 'right' },
      { key: 'm_fab_div',                  label: 'M_FAB_DIV',               editable: false },
      { key: 'm_yarn',                     label: 'M_YARN',                  editable: false },
      { key: 'm_fab_main_mvgr_1',          label: 'M_FAB_MAIN_MVGR_1',       editable: false },
      { key: 'm_fab_main_mvgr_2',          label: 'M_FAB_MAIN_MVGR_2',       editable: false },
      { key: 'm_construction',             label: 'M_CONSTRUCTION',          editable: false },
      { key: 'm_ounz',                     label: 'M_OUNZ',                  editable: false },
      { key: 'm_width',                    label: 'M_WIDTH',                 editable: false },
      { key: 'm_weave_01',                 label: 'M_WEAVE_01',              editable: false },
      { key: 'm_weave_02',                 label: 'M_WEAVE_02',              editable: false },
      { key: 'm_count',                    label: 'M_COUNT',                 editable: false },
      { key: 'm_composition',              label: 'M_COMPOSITION',           editable: false },
      { key: 'm_finish',                   label: 'M_FINISH',                editable: false },
      { key: 'm_gsm',                      label: 'M_GSM',                   editable: false },
      { key: 'm_lycra',                    label: 'M_LYCRA',                 editable: false },
      { key: 'created_at',                 label: 'Created At',              editable: false },
    ],
    searchColumns: ['fabric_article_description', 'fabric_article_number', 'major_category', 'division', 'sub_division'],
    displayColumns: ['fabric_article_number', 'fabric_article_description', 'major_category'],
    defaultSort: { column: 'fabric_article_number', dir: 'asc' },
  },
  'precise-body-article': {
    kind: 'raw',
    tableName: 'precise_body_article_consumption',
    idColumn: 'id',
    columns: [
      { key: 'id',                        label: 'ID',                   editable: false },
      { key: 'division',                  label: 'Division',             editable: false },
      { key: 'sub_division',              label: 'Sub Division',         editable: false },
      { key: 'major_category',            label: 'Major Category',       editable: false },
      { key: 'macro_body_description',    label: 'Macro Body Desc',      editable: false },
      { key: 'micro_body_article_number', label: 'Article Number',       editable: false },
      { key: 'm_neck_type',               label: 'Neck Type',            editable: false },
      { key: 'm_neck_style',              label: 'Neck Style',           editable: false },
      { key: 'm_collar_type',             label: 'Collar Type',          editable: false },
      { key: 'm_collar_style',            label: 'Collar Style',         editable: false },
      { key: 'm_sleeves_main_style',      label: 'Sleeves Main Style',   editable: false },
      { key: 'm_sleeve_fold',             label: 'Sleeve Fold',          editable: false },
      { key: 'm_placket',                 label: 'Placket',              editable: false },
      { key: 'm_blt_type',               label: 'Belt Type',             editable: false },
      { key: 'm_blt_style',              label: 'Belt Style',             editable: false },
      { key: 'm_btm_fold',               label: 'Bottom Fold',           editable: false },
      { key: 'm_pocket',                 label: 'Pocket',                editable: false },
      { key: 'm_no_of_pocket',           label: 'No. of Pockets',        editable: false },
      { key: 'm_extra_pocket',           label: 'Extra Pocket',          editable: false },
      { key: 'm_length',                 label: 'Length',                editable: false },
      { key: 'm_fit',                    label: 'Fit',                   editable: false },
      { key: 'body_style',               label: 'Body Style',            editable: false },
      { key: 'cutting_value',            label: 'Cutting Value',         editable: false, align: 'right' },
      { key: 'stitching_sam',            label: 'Stitching SAM',         editable: false, align: 'right' },
      { key: 'sam_val',                  label: 'SAM Val',               editable: false, align: 'right' },
      { key: 'st_val',                   label: 'ST Val',                editable: false, align: 'right' },
      { key: 'ironing_sam',              label: 'Ironing SAM',           editable: false, align: 'right' },
      { key: 'finishing_sam',            label: 'Finishing SAM',         editable: false, align: 'right' },
      { key: 'finishig_cost',            label: 'Finishing Cost',        editable: false, align: 'right' },
      { key: 'total_cmp_cost',           label: 'Total CMP Cost',        editable: false, align: 'right' },
      { key: 'width_56',                 label: 'Width 56"',             editable: false, align: 'right' },
      { key: 'width_58',                 label: 'Width 58"',             editable: false, align: 'right' },
      { key: 'width_60',                 label: 'Width 60"',             editable: false, align: 'right' },
      { key: 'created_at',               label: 'Created At',            editable: false },
      { key: 'updated_at',               label: 'Updated At',            editable: false },
    ],
    searchColumns: ['major_category', 'sub_division', 'division', 'macro_body_description', 'micro_body_article_number'],
    displayColumns: ['micro_body_article_number', 'macro_body_description', 'major_category'],
    defaultSort: { column: 'id', dir: 'desc' },
  },
  'raw-articles': {
    kind: 'prisma',
    delegateName: 'rawArticle',
    idColumn: 'id',
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'presentationNo', label: 'Presentation No.', editable: false },
      { key: 'vendorCode', label: 'Vendor Code', editable: false },
      { key: 'vendorName', label: 'Vendor Name', editable: false },
      { key: 'division', label: 'Division', editable: false },
      { key: 'subDivision', label: 'Sub Division', editable: false },
      { key: 'majorCategory', label: 'Major Category', editable: false },
      { key: 'presentationReceivedDate', label: 'Presentation Received', type: 'date', editable: false },
      { key: 'designNumber', label: 'Design Number', editable: false },
      { key: 'fabric', label: 'Fabric', editable: false },
      { key: 'noOfColors', label: 'No. of Colors', editable: false },
      { key: 'price', label: 'Price', align: 'right', editable: false },
      { key: 'imageUrl', label: 'Image URL', editable: false },
      { key: 'presentationsType', label: 'Presentation Type', editable: false },
      { key: 'uniqueKey', label: 'Unique Key', editable: false },
      { key: 'source', label: 'Source', editable: false },
      { key: 'status', label: 'Status', editable: false },
      { key: 'retryCount', label: 'Retry Count', editable: false },
      { key: 'errorMessage', label: 'Error Message', editable: false },
      { key: 'extractedAt', label: 'Extracted At', type: 'date', editable: false },
      { key: 'flatId', label: 'Flat ID', editable: false },
      { key: 'lockedUntil', label: 'Locked Until', type: 'date', editable: false },
      { key: 'articleNumber', label: 'Article Number', editable: false },
      { key: 'createdAt', label: 'Created At', type: 'date', editable: false },
      { key: 'updatedAt', label: 'Updated At', type: 'date', editable: false },
    ],
    searchColumns: ['presentationNo', 'vendorCode', 'vendorName', 'division', 'subDivision', 'majorCategory', 'designNumber', 'articleNumber', 'status'],
    displayColumns: ['presentationNo'],
    defaultSort: { field: 'createdAt', dir: 'desc' },
  },
  // Basic Accessories — the totals row per major category. The per-accessory
  // qty/rate breakdown lives in basic_trim_cost_component and is maintained
  // through the Excel upload/export on the Admin Expenses page, not this grid.
  'basic-accessories': {
    kind: 'prisma',
    delegateName: 'basicTrimCostMaster',
    idColumn: 'id',
    idIsNumeric: true,
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['majCat'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'div', label: 'Division' },
      { key: 'subDiv', label: 'Sub Division' },
      { key: 'majCat', label: 'Major Category' },
      { key: 'trimsTotal', label: 'Basic Trims Total (Rs/pc)', align: 'right' },
      { key: 'packagingTotal', label: 'Packaging Total (Rs/pc)', align: 'right' },
      { key: 'threadCost', label: 'Thread Cost (Rs/pc)', align: 'right' },
      { key: 'basicTrimsCost', label: 'Basic & Trims Cost (Rs/pc)', align: 'right' },
      { key: 'createdAt', label: 'Created At', type: 'date', editable: false },
      { key: 'updatedAt', label: 'Updated At', type: 'date', editable: false },
    ],
    searchColumns: ['div', 'subDiv', 'majCat'],
    displayColumns: ['majCat', 'div'],
    defaultSort: { field: 'majCat', dir: 'asc' },
  },
  // CMP Cost Master — average rough CMP cost per major category, from the
  // "SAM MASTER.xlsx" workbook. Auto-fills body_article_data.cmp_cost on the
  // New Article page (see ApproverController.getRoughCmpCost).
  'basic-trim-master': {
    kind: 'prisma',
    delegateName: 'basicTrimMaster',
    idColumn: 'id',
    idIsNumeric: true,
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['attributeName', 'type'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'attributeName', label: 'Attribute Name' },
      { key: 'type', label: 'Type' },
      { key: 'bt1', label: 'BT-1', align: 'right' },
      { key: 'bt2', label: 'BT-2', align: 'right' },
      { key: 'createdAt', label: 'Created At', editable: false },
      { key: 'updatedAt', label: 'Updated At', editable: false },
    ],
    searchColumns: ['attributeName', 'type'],
    displayColumns: ['attributeName', 'type'],
    defaultSort: { field: 'attributeName', dir: 'asc' },
  },
  'cmp-cost-master': {
    kind: 'prisma',
    delegateName: 'roughCmpCostMaster',
    idColumn: 'id',
    idIsNumeric: true,
    allowCreate: true,
    allowDelete: true,
    requiredOnCreate: ['majCat'],
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'div', label: 'Division' },
      { key: 'subDiv', label: 'Sub Division' },
      { key: 'majCat', label: 'Major Category' },
      { key: 'cuttingSam', label: 'Cutting SAM', align: 'right' },
      { key: 'cuttingVal', label: 'Cutting Val', align: 'right' },
      { key: 'stitchingSam', label: 'Stitching SAM', align: 'right' },
      { key: 'stitchingVal', label: 'Stitching Val', align: 'right' },
      { key: 'ironingSam', label: 'Ironing SAM', align: 'right' },
      { key: 'ironingVal', label: 'Ironing Val', align: 'right' },
      { key: 'finishingSam', label: 'Finishing SAM', align: 'right' },
      { key: 'finishingVal', label: 'Finishing Val', align: 'right' },
      { key: 'cmpCost', label: 'CMP Cost (Rs/pc)', align: 'right' },
      { key: 'createdAt', label: 'Created At', editable: false },
      { key: 'updatedAt', label: 'Updated At', editable: false },
    ],
    searchColumns: ['div', 'subDiv', 'majCat'],
    displayColumns: ['majCat', 'div'],
    defaultSort: { field: 'majCat', dir: 'asc' },
  },
  'vendor-master': {
    kind: 'prisma',
    delegateName: 'masterVendorDetail',
    idColumn: 'id',
    idIsNumeric: true,
    columns: [
      { key: 'id', label: 'ID', editable: false },
      { key: 'vendorCode', label: 'Vendor Code', editable: false },
      { key: 'vendorName', label: 'Vendor Name', editable: false },
      { key: 'vendorCity', label: 'Vendor City', editable: false },
      { key: 'vendorRegion', label: 'Vendor Region', editable: false },
      { key: 'mergeVendorCode', label: 'Merge Vendor Code', editable: false },
      { key: 'mergeVendorName', label: 'Merge Vendor Name', editable: false },
      { key: 'mergeVendorCity', label: 'Merge Vendor City', editable: false },
      { key: 'mergeVendorRegion', label: 'Merge Vendor Region', editable: false },
      { key: 'syncedAt', label: 'Synced At', type: 'date', editable: false },
    ],
    searchColumns: ['vendorCode', 'vendorName', 'vendorCity', 'vendorRegion', 'mergeVendorCode', 'mergeVendorName'],
    displayColumns: ['vendorCode', 'vendorName'],
    defaultSort: { field: 'syncedAt', dir: 'desc' },
  },
  hierarchy: {
    kind: 'hierarchy',
    idColumn: 'major_category_code',
    columns: [
      { key: 'division_code', label: 'Division Code', editable: false },
      { key: 'division', label: 'Division', editable: false },
      { key: 'sub_division_code', label: 'Sub Division Code', editable: false },
      { key: 'sub_division', label: 'Sub Division', editable: false },
      { key: 'major_category_code', label: 'Major Category Code', editable: false },
      { key: 'major_category', label: 'Major Category' },
      { key: 'full_form', label: 'Full Form' },
      { key: 'description', label: 'Description' },
      { key: 'mc_code', label: 'MC Code' },
      { key: 'mc_des', label: 'MC Description' },
      { key: 'fabric_division', label: 'Fabric Division' },
      { key: 'garment_type', label: 'Garment Type', editable: false },
      { key: 'display_order', label: 'Display Order' },
      { key: 'is_active', label: 'Active' },
      { key: 'created_at', label: 'Created At', type: 'date', editable: false },
      { key: 'updated_at', label: 'Updated At', type: 'date', editable: false },
    ],
    searchColumns: ['division', 'sub_division', 'major_category', 'mc_code'],
    displayColumns: ['division', 'sub_division', 'major_category'],
    defaultSort: { column: 'division', dir: 'asc' },
  },
};

/** GET /admin/expense-table/:tableKey?page=&limit=&search=&sortBy=&sortDir= */
/** Parses the `filters` query param — a JSON object of column key -> array of
 * exact values to match (checkbox-style column filters, additive to the
 * free-text `search` box, not a replacement for it). Whitelisted against
 * this table's own configured columns (it's client-supplied), and anything
 * malformed is dropped rather than erroring — a bad filter should just not
 * filter, not break the page. */
function parseExpenseColumnFilters(raw: string | undefined, validKeys: Set<string>): Record<string, string[]> {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

  const result: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!validKeys.has(key) || !Array.isArray(value) || value.length === 0) continue;
    const values = value.filter((v): v is string | number | boolean => v !== null && v !== undefined).map((v) => String(v));
    if (values.length > 0) result[key] = values;
  }
  return result;
}

// ── Expense Data page stats ─────────────────────────────────────────────────
// Row count, last change time and open change requests per master table, for
// the Expense Data landing page. Counts hit big tables (maj_cat_grid_values
// is 200k+ rows), so the result is cached for a minute.
const EXPENSE_STATS_TTL_MS = 60_000;
let expenseStatsCache: { at: number; data: Record<string, { rows: number; updatedAt: string | null }> } | null = null;
const STATS_TIME_KEYS = ['updated_at', 'updatedAt', 'uploaded_at', 'uploadedAt', 'created_at', 'createdAt', 'syncedAt', 'synced_at'];

async function computeExpenseTableStat(config: ExpenseTableConfig): Promise<{ rows: number; updatedAt: string | null }> {
  const keys = new Set(config.columns.map((c) => c.key));
  const timeKey = STATS_TIME_KEYS.find((k) => keys.has(k)) ?? null;
  const toIso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);

  if (config.kind === 'prisma') {
    const delegate = (prisma as any)[config.delegateName];
    const where = config.baseWhere ?? {};
    const [rows, agg] = await Promise.all([
      delegate.count({ where }),
      timeKey ? delegate.aggregate({ where, _max: { [timeKey]: true } }) : Promise.resolve(null),
    ]);
    return { rows: Number(rows), updatedAt: timeKey ? toIso(agg?._max?.[timeKey]) : null };
  }
  if (config.kind === 'raw') {
    const tableSql = Prisma.raw(`"${config.tableName}"`);
    const maxSql = timeKey ? Prisma.raw(`MAX("${timeKey}")`) : Prisma.raw('NULL');
    const r = await prisma.$queryRaw<{ total: bigint; last: Date | null }[]>(
      Prisma.sql`SELECT COUNT(*)::bigint AS total, ${maxSql} AS last FROM ${tableSql}`
    );
    return { rows: Number(r[0]?.total ?? 0), updatedAt: toIso(r[0]?.last) };
  }
  const r = await prisma.$queryRaw<{ total: bigint; last: Date | null }[]>(
    Prisma.sql`SELECT COUNT(*)::bigint AS total, MAX(c.updated_at) AS last FROM categories c
      JOIN sub_departments sd ON sd.id = c.sub_department_id
      JOIN departments d ON d.id = sd.department_id`
  );
  return { rows: Number(r[0]?.total ?? 0), updatedAt: toIso(r[0]?.last) };
}

export async function getExpenseTableStats(_req: Request, res: Response) {
  if (!expenseStatsCache || Date.now() - expenseStatsCache.at > EXPENSE_STATS_TTL_MS) {
    const entries = await Promise.all(
      Object.entries(EXPENSE_TABLE_REGISTRY).map(async ([key, config]) => {
        try {
          return [key, await withPrismaRetry(() => computeExpenseTableStat(config))] as const;
        } catch (err) {
          console.warn(`[expense-stats] ${key} failed:`, (err as Error).message);
          return [key, { rows: 0, updatedAt: null }] as const;
        }
      })
    );
    expenseStatsCache = { at: Date.now(), data: Object.fromEntries(entries) };
  }
  // Pending requests change often and the query is cheap — never cached.
  const pendingGroups = await withPrismaRetry(() =>
    prisma.expenseChangeRequest.groupBy({ by: ['tableKey'], where: { status: 'PENDING' }, _count: { _all: true } })
  );
  const pending: Record<string, number> = {};
  for (const g of pendingGroups) pending[g.tableKey] = g._count._all;

  const data: Record<string, { rows: number; updatedAt: string | null; pending: number }> = {};
  for (const [key, s] of Object.entries(expenseStatsCache.data)) data[key] = { ...s, pending: pending[key] ?? 0 };
  return res.json({ success: true, data });
}

/** Rows of one table that have an open change request — drives the table
 * page's "Request" column and stops a second request being raised there. */
export async function getExpenseTablePendingRows(req: Request, res: Response) {
  const { tableKey } = req.params;
  if (!EXPENSE_TABLE_REGISTRY[tableKey]) {
    return res.status(404).json({ success: false, error: `Unknown table key: ${tableKey}` });
  }
  const rows = await withPrismaRetry(() =>
    prisma.expenseChangeRequest.findMany({
      where: { tableKey, status: 'PENDING', rowId: { not: null } },
      select: { rowId: true, operation: true },
    })
  );
  const data: Record<string, 'UPDATE' | 'DELETE'> = {};
  for (const r of rows) if (r.rowId && r.operation !== 'CREATE') data[r.rowId] = r.operation as 'UPDATE' | 'DELETE';
  // Rows inside a pending bulk delete or bulk edit count as pending too.
  for (const [id, held] of await idsInPendingBulkRequests(tableKey)) data[id] = held.operation;
  return res.json({ success: true, data });
}

export async function getExpenseTableData(req: Request, res: Response) {
  const { tableKey } = req.params;
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) {
    return res.status(404).json({ success: false, error: `Unknown table key: ${tableKey}` });
  }

  const { page, limit, search, sortBy, sortDir, filters } = req.query as Record<string, string | undefined>;
  const pageNum = Math.max(1, parseInt(page ?? '1', 10) || 1);
  const limitNum = Math.min(200, Math.max(1, parseInt(limit ?? '50', 10) || 50));
  const skip = (pageNum - 1) * limitNum;
  const dir: 'asc' | 'desc' = sortDir === 'asc' ? 'asc' : sortDir === 'desc' ? 'desc' : config.defaultSort.dir;
  const searchTerm = search?.trim() || undefined;

  try {
    if (config.kind === 'prisma') {
      const validFields = new Set(config.columns.map((c) => c.key));
      const sortField = sortBy && validFields.has(sortBy) ? sortBy : config.defaultSort.field;
      const delegate = (prisma as any)[config.delegateName];
      const columnFilters = parseExpenseColumnFilters(filters, validFields);

      const andConditions: any[] = [];
      if (config.baseWhere) andConditions.push(config.baseWhere);
      if (searchTerm) {
        andConditions.push({ OR: config.searchColumns.map((f) => ({ [f]: { contains: searchTerm, mode: 'insensitive' as const } })) });
      }
      for (const [col, values] of Object.entries(columnFilters)) {
        andConditions.push({ [col]: { in: values } });
      }
      const where = andConditions.length > 0 ? { AND: andConditions } : {};

      const [total, rows] = await withPrismaRetry(() =>
        prisma.$transaction([
          delegate.count({ where }),
          delegate.findMany({ where, orderBy: { [sortField]: dir }, skip, take: limitNum }),
        ])
      );

      return res.json({ data: rows, total, page: pageNum, limit: limitNum, totalPages: Math.ceil(total / limitNum) });
    }

    if (config.kind === 'raw') {
      const validColumns = new Set(config.columns.map((c) => c.key));
      const sortColumn = sortBy && validColumns.has(sortBy) ? sortBy : config.defaultSort.column;
      const columnFilters = parseExpenseColumnFilters(filters, validColumns);

      const clauses: ReturnType<typeof Prisma.sql>[] = [];
      if (searchTerm) {
        clauses.push(
          Prisma.sql`(${Prisma.join(
            config.searchColumns.map(
              (col) => Prisma.sql`${Prisma.raw(`"${col}"`)}::text ILIKE ${'%' + searchTerm + '%'}`
            ),
            ' OR '
          )})`
        );
      }
      for (const [col, values] of Object.entries(columnFilters)) {
        clauses.push(Prisma.sql`${Prisma.raw(`"${col}"`)}::text = ANY(${values})`);
      }
      const whereSql = clauses.length > 0 ? Prisma.sql`WHERE ${Prisma.join(clauses, ' AND ')}` : Prisma.empty;

      const orderSql = Prisma.sql`ORDER BY ${Prisma.raw(`"${sortColumn}"`)} ${Prisma.raw(dir.toUpperCase())}`;
      const tableSql = Prisma.raw(`"${config.tableName}"`);

      const [countRows, rows] = await withPrismaRetry(() =>
        Promise.all([
          prisma.$queryRaw<{ total: bigint }[]>(Prisma.sql`SELECT COUNT(*)::bigint AS total FROM ${tableSql} ${whereSql}`),
          prisma.$queryRaw<any[]>(Prisma.sql`SELECT * FROM ${tableSql} ${whereSql} ${orderSql} LIMIT ${limitNum} OFFSET ${skip}`),
        ])
      );

      const total = Number(countRows[0]?.total ?? 0);
      return res.json({ data: serializeBigInts(rows), total, page: pageNum, limit: limitNum, totalPages: Math.ceil(total / limitNum) });
    }

    // kind === 'hierarchy' — flattened departments ⋈ sub_departments ⋈ categories
    const sortColumnMap: Record<string, string> = {
      division: 'd.name',
      sub_division: 'sd.name',
      major_category: 'c.name',
      mc_code: 'c.merchandise_code',
    };
    const sortColumn = (sortBy && sortColumnMap[sortBy]) || sortColumnMap[config.defaultSort.column];

    const whereSql = searchTerm
      ? Prisma.sql`WHERE d.name ILIKE ${'%' + searchTerm + '%'} OR sd.name ILIKE ${'%' + searchTerm + '%'} OR c.name ILIKE ${'%' + searchTerm + '%'} OR c.code ILIKE ${'%' + searchTerm + '%'} OR c.merchandise_code ILIKE ${'%' + searchTerm + '%'}`
      : Prisma.empty;

    const orderSql = Prisma.sql`ORDER BY ${Prisma.raw(sortColumn)} ${Prisma.raw(dir.toUpperCase())}`;

    const baseFrom = Prisma.sql`FROM categories c
      JOIN sub_departments sd ON sd.id = c.sub_department_id
      JOIN departments d ON d.id = sd.department_id
      ${whereSql}`;

    const [countRows, rows] = await withPrismaRetry(() =>
      Promise.all([
        prisma.$queryRaw<{ total: bigint }[]>(Prisma.sql`SELECT COUNT(*)::bigint AS total ${baseFrom}`),
        prisma.$queryRaw<any[]>(Prisma.sql`
          SELECT
            d.code AS division_code, d.name AS division,
            sd.code AS sub_division_code, sd.name AS sub_division,
            c.code AS major_category_code, c.name AS major_category,
            c.full_form, c.description,
            c.merchandise_code AS mc_code, c.merchandise_desc AS mc_des,
            c.fabric_division, c.garment_type, c.display_order, c.is_active,
            c.created_at, c.updated_at
          ${baseFrom}
          ${orderSql}
          LIMIT ${limitNum} OFFSET ${skip}
        `),
      ])
    );

    const total = Number(countRows[0]?.total ?? 0);
    return res.json({ data: rows, total, page: pageNum, limit: limitNum, totalPages: Math.ceil(total / limitNum) });
  } catch (error: any) {
    console.error(`[ExpenseTableData] Error fetching "${tableKey}":`, error);
    return res.status(500).json({ success: false, error: error.message });
  }
}

/** GET /admin/expense-table/:tableKey/column/:column/options — distinct
 * existing values for one column, sorted, for populating a dropdown on the
 * add/edit form (e.g. Attribute Name on National Grid, or Sub Division /
 * Major Category / Segment Type on Segment Master) instead of free-typing
 * something that has to match an existing taxonomy exactly. `column` is
 * checked against this table's own configured columns first — it's a route
 * param, so this is what stops it being used to probe arbitrary columns. */
export async function getExpenseColumnOptions(req: Request, res: Response) {
  const { tableKey, column } = req.params;
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) {
    return res.status(404).json({ success: false, error: `Unknown table key: ${tableKey}` });
  }
  if (!config.columns.some((c) => c.key === column)) {
    return res.status(400).json({ success: false, error: `Unknown column: ${column}` });
  }

  try {
    let values: any[];

    if (config.kind === 'prisma') {
      // No `where: { not: null }` here — some of these columns are
      // non-nullable, and Prisma rejects that filter on a required field;
      // nulls/blanks are dropped below instead, uniformly for both branches.
      const delegate = (prisma as any)[config.delegateName];
      const rows = (await withPrismaRetry(() =>
        delegate.findMany({
          where: config.baseWhere ?? {},
          distinct: [column],
          select: { [column]: true },
          orderBy: { [column]: 'asc' },
          take: 1000,
        })
      )) as any[];
      values = rows.map((r) => r[column]);
    } else if (config.kind === 'raw') {
      const colSql = Prisma.raw(`"${column}"`);
      const tableSql = Prisma.raw(`"${config.tableName}"`);
      const rows = await withPrismaRetry(() =>
        prisma.$queryRaw<Record<string, any>[]>(
          Prisma.sql`SELECT DISTINCT ${colSql} AS value FROM ${tableSql} WHERE ${colSql} IS NOT NULL ORDER BY ${colSql} ASC LIMIT 1000`
        )
      );
      values = rows.map((r) => r.value);
    } else {
      return res.status(400).json({ success: false, error: 'Column options are not supported for this table.' });
    }

    const cleaned = [...new Set(values.filter((v) => v !== null && v !== undefined && String(v).trim() !== ''))];
    return res.json({ success: true, data: cleaned });
  } catch (error: any) {
    console.error(`[Expense] column-options error for "${tableKey}"."${column}":`, error);
    return res.status(500).json({ success: false, error: error.message });
  }
}

/** GET /admin/expense-table/:tableKey/column/:fromColumn/mapped-to/:toColumn
 * — a lookup table of `fromColumn` value -> `toColumn` value, built from
 * every existing row, for auto-filling one field from another on the
 * add/edit form (e.g. Size Master: pick a Major Category, Sub Division
 * fills itself in) instead of asking for the same fact twice. Only
 * meaningful where the relationship is really 1:1 in the data — if a
 * `fromColumn` value appears with more than one `toColumn` value, this just
 * returns whichever happens to sort last; the caller treats the result as a
 * convenience default, not a constraint, so that's an acceptable fallback,
 * not a correctness bug. Both columns are checked against this table's own
 * configured columns first — they're route params, so that's what stops
 * this being used to probe arbitrary columns. */
export async function getExpenseColumnMapping(req: Request, res: Response) {
  const { tableKey, fromColumn, toColumn } = req.params;
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) {
    return res.status(404).json({ success: false, error: `Unknown table key: ${tableKey}` });
  }
  if (!config.columns.some((c) => c.key === fromColumn) || !config.columns.some((c) => c.key === toColumn)) {
    return res.status(400).json({ success: false, error: 'Unknown column.' });
  }

  try {
    let pairs: { from: any; to: any }[];

    if (config.kind === 'prisma') {
      const delegate = (prisma as any)[config.delegateName];
      const rows = (await withPrismaRetry(() =>
        delegate.findMany({
          distinct: [fromColumn],
          select: { [fromColumn]: true, [toColumn]: true },
          orderBy: { [fromColumn]: 'asc' },
          take: 5000,
        })
      )) as any[];
      pairs = rows.map((r) => ({ from: r[fromColumn], to: r[toColumn] }));
    } else if (config.kind === 'raw') {
      const fromSql = Prisma.raw(`"${fromColumn}"`);
      const toSql = Prisma.raw(`"${toColumn}"`);
      const tableSql = Prisma.raw(`"${config.tableName}"`);
      const rows = await withPrismaRetry(() =>
        prisma.$queryRaw<{ from: any; to: any }[]>(
          Prisma.sql`SELECT DISTINCT ON (${fromSql}) ${fromSql} AS from, ${toSql} AS to FROM ${tableSql} WHERE ${fromSql} IS NOT NULL ORDER BY ${fromSql} ASC, ${toSql} DESC LIMIT 5000`
        )
      );
      pairs = rows;
    } else {
      return res.status(400).json({ success: false, error: 'Column mapping is not supported for this table.' });
    }

    const map: Record<string, string> = {};
    for (const { from, to } of pairs) {
      if (from === null || from === undefined || String(from).trim() === '') continue;
      if (to === null || to === undefined || String(to).trim() === '') continue;
      map[String(from)] = String(to);
    }
    return res.json({ success: true, data: map });
  } catch (error: any) {
    console.error(`[Expense] column-mapping error for "${tableKey}" "${fromColumn}"->"${toColumn}":`, error);
    return res.status(500).json({ success: false, error: error.message });
  }
}

function coercePrismaId(config: PrismaExpenseTableConfig, rowId: string): string | number {
  return config.idIsNumeric ? Number(rowId) : rowId;
}

/** hierarchy's editable keys are the SELECT aliases used by getExpenseTableData,
 * which don't all match `categories`' real column names — translate before UPDATE. */
const HIERARCHY_COLUMN_TO_REAL: Record<string, string> = {
  major_category: 'name',
  mc_code: 'merchandise_code',
  mc_des: 'merchandise_desc',
  fabric_division: 'fabric_division',
  is_active: 'is_active',
};

/** Fetches one row's current values for the expense change-request workflow —
 * used both to snapshot "old" values when a request is created and to
 * re-verify nothing drifted before applying an approved change. Returns null
 * if the row no longer exists. `tableKey` is resolved against the same
 * allowlisted registry as getExpenseTableData. */
export async function fetchExpenseRowById(tableKey: string, rowId: string): Promise<Record<string, any> | null> {
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) return null;

  if (config.kind === 'prisma') {
    const delegate = (prisma as any)[config.delegateName];
    const id = coercePrismaId(config, rowId);
    const row = await delegate.findUnique({ where: { [config.idColumn]: id } });
    return row ? serializeBigInts(row) : null;
  }

  if (config.kind === 'raw') {
    const tableSql = Prisma.raw(`"${config.tableName}"`);
    const idColSql = Prisma.raw(`"${config.idColumn}"`);
    const rows = await prisma.$queryRaw<any[]>(
      Prisma.sql`SELECT * FROM ${tableSql} WHERE ${idColSql} = ${Number(rowId)} LIMIT 1`
    );
    return rows[0] ? serializeBigInts(rows[0]) : null;
  }

  // hierarchy — keyed by categories.code (exposed as major_category_code)
  const rows = await prisma.$queryRaw<any[]>(Prisma.sql`
    SELECT
      d.code AS division_code, d.name AS division,
      sd.code AS sub_division_code, sd.name AS sub_division,
      c.code AS major_category_code, c.name AS major_category,
      c.merchandise_code AS mc_code, c.merchandise_desc AS mc_des,
      c.fabric_division, c.garment_type, c.is_active
    FROM categories c
    JOIN sub_departments sd ON sd.id = c.sub_department_id
    JOIN departments d ON d.id = sd.department_id
    WHERE c.code = ${rowId}
    LIMIT 1
  `);
  return rows[0] ?? null;
}

/** Either the top-level client or an in-flight `prisma.$transaction`
 * callback's client — see the `client` param on each apply function below. */
type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

/**
 * Looks up the actual Postgres type of each column in `keys` on `tableName`,
 * so a raw INSERT/UPDATE can cast its (always-string, since they arrive as
 * JSON) bound values to match. Needed because node-postgres/Prisma send a JS
 * string parameter with an explicit `text` OID — Postgres allows an
 * *implicit* text->varchar assignment (which is why this went unnoticed for
 * every varchar-only raw table so far), but text->numeric/boolean/date/... is
 * NOT an implicit assignment cast, so writing e.g. a price segment's `min`/
 * `max` (numeric) without an explicit `::numeric` throws
 * "column is of type X but expression is of type text". Cast EVERY column
 * (not just numeric ones) for robustness across whatever raw table this runs
 * against next.
 */
async function getRawColumnTypes(
  client: PrismaOrTx,
  tableName: string,
  keys: string[]
): Promise<Map<string, string>> {
  if (keys.length === 0) return new Map();
  const rows = await client.$queryRaw<{ column_name: string; data_type: string }[]>(
    Prisma.sql`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = ${tableName} AND column_name = ANY(${keys})`
  );
  return new Map(rows.map((r) => [r.column_name, r.data_type]));
}

/** `value::<pg type>`, or just `value` if the type is unknown (falls back to
 * Postgres' default text handling — still correct for varchar/text columns). */
function castRawValue(value: any, pgType: string | undefined) {
  return pgType ? Prisma.sql`${value}::${Prisma.raw(pgType)}` : Prisma.sql`${value}`;
}

/** Applies an already-approved change to the real row. Only ever called after
 * final approval, with every key in `changes` already validated against the
 * table's editable-column allowlist by the caller.
 *
 * `client` defaults to the top-level connection but should be passed the
 * transaction client from an enclosing `prisma.$transaction(...)` whenever
 * this write must be atomic with something else (e.g. the request's own
 * status update and its audit-log entry) — see actOnExpenseChangeRequest. */
export async function applyExpenseRowUpdate(
  tableKey: string,
  rowId: string,
  changes: Record<string, any>,
  client: PrismaOrTx = prisma
): Promise<void> {
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) throw new Error(`Unknown table key: ${tableKey}`);
  const keys = Object.keys(changes);
  if (keys.length === 0) return;

  if (config.kind === 'prisma') {
    const delegate = (client as any)[config.delegateName];
    const id = coercePrismaId(config, rowId);
    await delegate.update({ where: { [config.idColumn]: id }, data: changes });
    return;
  }

  if (config.kind === 'raw') {
    const colTypes = await getRawColumnTypes(client, config.tableName, keys);
    const tableSql = Prisma.raw(`"${config.tableName}"`);
    const idColSql = Prisma.raw(`"${config.idColumn}"`);
    const setSql = Prisma.join(
      keys.map((k) => Prisma.sql`${Prisma.raw(`"${k}"`)} = ${castRawValue(changes[k], colTypes.get(k))}`),
      ', '
    );
    await client.$executeRaw(Prisma.sql`UPDATE ${tableSql} SET ${setSql} WHERE ${idColSql} = ${Number(rowId)}`);
    return;
  }

  // hierarchy — only categories' own columns are editable, keyed by code
  const realKeys = keys.map((k) => HIERARCHY_COLUMN_TO_REAL[k] ?? k);
  const hierarchyColTypes = await getRawColumnTypes(client, 'categories', realKeys);
  const setSql = Prisma.join(
    keys.map((k) => {
      const realKey = HIERARCHY_COLUMN_TO_REAL[k] ?? k;
      return Prisma.sql`${Prisma.raw(`"${realKey}"`)} = ${castRawValue(changes[k], hierarchyColTypes.get(realKey))}`;
    }),
    ', '
  );
  await client.$executeRaw(Prisma.sql`UPDATE categories SET ${setSql} WHERE code = ${rowId}`);
}

/** Inserts a brand-new row for an approved CREATE change request and returns
 * the id it was given, so the request can record what it actually created.
 * Only ever called after final (MDM) approval, with every key in `values`
 * already validated against the table's editable-column allowlist.
 *
 * `client` — see applyExpenseRowUpdate's doc comment above. */
export async function applyExpenseRowInsert(
  tableKey: string,
  values: Record<string, any>,
  client: PrismaOrTx = prisma
): Promise<string> {
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) throw new Error(`Unknown table key: ${tableKey}`);
  if (!config.allowCreate) throw new Error(`Adding rows is not supported for "${tableKey}".`);

  const keys = Object.keys(values);
  if (keys.length === 0) throw new Error('No values were supplied for the new row.');

  if (config.kind === 'prisma') {
    const delegate = (client as any)[config.delegateName];
    const created = await delegate.create({ data: values });
    return String(created[config.idColumn]);
  }

  if (config.kind === 'raw') {
    const colTypes = await getRawColumnTypes(client, config.tableName, keys);
    const tableSql = Prisma.raw(`"${config.tableName}"`);
    const idColSql = Prisma.raw(`"${config.idColumn}"`);
    const colsSql = Prisma.join(keys.map((k) => Prisma.raw(`"${k}"`)), ', ');
    const valsSql = Prisma.join(keys.map((k) => castRawValue(values[k], colTypes.get(k))), ', ');
    const rows = await client.$queryRaw<any[]>(
      Prisma.sql`INSERT INTO ${tableSql} (${colsSql}) VALUES (${valsSql}) RETURNING ${idColSql}`
    );
    const inserted = serializeBigInts(rows[0] ?? {});
    return String(inserted[config.idColumn]);
  }

  // hierarchy — a category needs a parent sub-department the flat grid doesn't
  // model, so new rows are created through Hierarchy Management instead.
  throw new Error('Adding rows is not supported for the hierarchy view.');
}

/** Deletes a row for an approved DELETE change request. Only ever called after
 * final (MDM) approval; the request keeps a full snapshot of the row in its
 * `changes` blob so the audit trail outlives the row.
 *
 * `client` — see applyExpenseRowUpdate's doc comment above. */
export async function applyExpenseRowDelete(
  tableKey: string,
  rowId: string,
  client: PrismaOrTx = prisma
): Promise<void> {
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) throw new Error(`Unknown table key: ${tableKey}`);
  if (!config.allowDelete) throw new Error(`Deleting rows is not supported for "${tableKey}".`);

  if (config.kind === 'prisma') {
    const delegate = (client as any)[config.delegateName];
    await delegate.delete({ where: { [config.idColumn]: coercePrismaId(config, rowId) } });
    return;
  }

  if (config.kind === 'raw') {
    const tableSql = Prisma.raw(`"${config.tableName}"`);
    const idColSql = Prisma.raw(`"${config.idColumn}"`);
    await client.$executeRaw(Prisma.sql`DELETE FROM ${tableSql} WHERE ${idColSql} = ${Number(rowId)}`);
    return;
  }

  // hierarchy — deleting a category cascades into articles/attributes, so it
  // stays in Hierarchy Management where those consequences are shown.
  throw new Error('Deleting rows is not supported for the hierarchy view.');
}

/** Builds a short human-readable label for a row from its table's displayColumns. */
export function buildExpenseRowLabel(tableKey: string, row: Record<string, any>): string | undefined {
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) return undefined;
  const parts = config.displayColumns.map((c) => row[c]).filter((v) => v !== null && v !== undefined && v !== '');
  return parts.length > 0 ? parts.join(' / ') : undefined;
}

// ─────────────────────────────── Body Fabric Consumption ────────────────────

/**
 * GET /api/admin/body-fabric-consumption/status
 * Returns row count from body_fabric_consumption.
 */
export const getBodyFabricConsumptionStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; categories: bigint }[]>`
      SELECT COUNT(*)::bigint                    AS total,
             COUNT(DISTINCT major_category)::bigint AS categories
      FROM body_fabric_consumption
    `;
    const r = rows[0] ?? { total: 0n, categories: 0n };
    res.json({ success: true, data: { total: Number(r.total), categories: Number(r.categories) } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/body-fabric-consumption/upload
 * Accepts an Excel file. Reads columns: DIV(0), SUB DIV(1), MAJ CAT(2), FAB_WIDTH(3), FAB CONSUMPTION(last/34), GSM(35).
 * Truncates and replaces the entire body_fabric_consumption table.
 */
export const uploadBodyFabricConsumption = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded.' });
      return;
    }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded file.' });
      return;
    }

    const cell = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };

    type FabRow = { division: string | null; sub_division: string | null; major_category: string; fab_width: number | null; fab_consumption: number | null; gsm: number | null };
    const rows: FabRow[] = [];
    const seen = new Set<string>();
    let skipped = 0;

    // Auto-detect header row (row 1 in new 6-col format, row 4 in legacy 36-col format).
    // FAB CONSUMPTION and GSM are found by scanning header text so both formats work.
    // FAB_WIDTH may carry an inch mark suffix (e.g. "56\"") — stripped before parsing.
    let headerRowNum = 1;
    let fabConsCol = 5; // default for 6-col format
    let gsmCol = 6;
    for (let r = 1; r <= Math.min(ws.rowCount, 10); r++) {
      const hr = ws.getRow(r);
      for (let c = 1; c <= 50; c++) {
        const h = cell(hr, c).toUpperCase().replace(/\s+/g, ' ');
        if (h === 'FAB CONSUMPTION') { fabConsCol = c; headerRowNum = r; }
        if (h === 'GSM') gsmCol = c;
      }
      if (fabConsCol !== 5 || gsmCol !== 6) break; // found
    }
    const dataStartRow = headerRowNum + 1;

    for (let r = dataStartRow; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const div    = cell(row, 1);
      const sub    = cell(row, 2);
      const majCat = cell(row, 3);
      const widthRaw = cell(row, 4);
      const consRaw  = cell(row, fabConsCol);
      const gsmRaw   = cell(row, gsmCol);

      if (!majCat && !div && !widthRaw) { skipped++; continue; }
      if (!majCat) { skipped++; continue; }

      // Strip inch mark (") before parsing — source format uses e.g. "56\""
      const widthNum = widthRaw !== '' ? parseFloat(widthRaw.replace(/"/g, '')) : null;
      const fabWidth = widthNum !== null && !isNaN(widthNum) ? widthNum : null;
      const fabCons  = consRaw  !== '' ? parseFloat(consRaw)  : null;
      const gsm      = gsmRaw   !== '' ? parseFloat(gsmRaw)   : null;

      const key = `${div}|${sub}|${majCat}|${widthRaw}`;
      if (seen.has(key)) continue;
      seen.add(key);

      rows.push({
        division:        div   || null,
        sub_division:    sub   || null,
        major_category:  majCat,
        fab_width:       fabWidth,
        fab_consumption: fabCons !== null && !isNaN(fabCons) ? fabCons : null,
        gsm:             gsm    !== null && !isNaN(gsm)      ? gsm     : null,
      });
    }

    const total = rows.length;
    const categories = new Set(rows.map(r => r.major_category)).size;

    const BATCH = 2000;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`TRUNCATE TABLE body_fabric_consumption RESTART IDENTITY`;
      for (let i = 0; i < rows.length; i += BATCH) {
        const batch = rows.slice(i, i + BATCH);
        await tx.$executeRaw`
          INSERT INTO body_fabric_consumption (division, sub_division, major_category, fab_width, fab_consumption, gsm)
          SELECT v.division, v.sub_division, v.major_category,
                 v.fab_width::numeric, v.fab_consumption::numeric, v.gsm::numeric
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
            AS v(division text, sub_division text, major_category text, fab_width text, fab_consumption text, gsm text)
        `;
      }
    }, { timeout: 5 * 60 * 1000 });

    console.log(`[BodyFabricConsumption] Done — ${total} rows across ${categories} major categories; ${skipped} skipped.`);
    res.json({
      success: true,
      message: `Uploaded ${total} rows across ${categories} major categories (${skipped} skipped).`,
      data: { total, categories },
    });
  } catch (error: any) {
    console.error('[BodyFabricConsumption] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// 6 columns only — the 30 size/age columns are always empty and not stored.
const FAB_CONS_HEADERS = ['DIV', 'SUB DIV', 'MAJ CAT', 'FAB_WIDTH', 'FAB CONSUMPTION', 'GSM'];

function buildFabConsSheet(wb: any, dataRows: any[]): any {
  const ws = wb.addWorksheet('summary');

  // Row 1 — headers (no blank rows above)
  const headerRow = ws.addRow(FAB_CONS_HEADERS);
  headerRow.eachCell((cell: any) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
    cell.alignment = { horizontal: 'center' };
  });

  // Data starts at row 2
  for (const row of dataRows) ws.addRow(row);

  ws.columns = [
    { width: 12 }, { width: 14 }, { width: 26 }, { width: 12 },
    { width: 18 }, { width: 10 },
  ];

  return ws;
}

/**
 * GET /api/admin/body-fabric-consumption/template
 * Downloads an Excel template matching the source upload format exactly
 * (sheet "summary", 36 columns, headers at row 4, one example data row at row 5).
 */
export const downloadBodyFabricConsumptionTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    // One example row: DIV, SUB DIV, MAJ CAT, FAB_WIDTH, FAB CONSUMPTION, GSM
    const exampleRow = ['KIDS', 'KI', 'IB_BERMUDA', '56"', 0.3, 280];
    buildFabConsSheet(wb, [exampleRow]);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="ROUGH-FAB_CONSUMPTION_MASTER_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[BodyFabricConsumption] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/body-fabric-consumption/download
 * Exports the full body_fabric_consumption table in the same 36-column format
 * as the source file. Only cols A-D and the last two cols (FAB CONSUMPTION/AI,
 * GSM/AJ) are populated; the 30 size/age columns in between are left blank
 * (they are not stored in the DB).
 */
export const downloadBodyFabricConsumptionData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const dbRows: any[] = await prisma.$queryRaw`
      SELECT division, sub_division, major_category, fab_width, fab_consumption, gsm
      FROM body_fabric_consumption
      ORDER BY division, sub_division, major_category, fab_width
    `;

    // 6-column rows: DIV, SUB DIV, MAJ CAT, FAB_WIDTH, FAB CONSUMPTION, GSM
    const dataRows = dbRows.map((r) => [
      r.division      ?? '',
      r.sub_division  ?? '',
      r.major_category ?? '',
      r.fab_width     != null ? `${Number(r.fab_width)}"` : '',
      r.fab_consumption != null ? Number(r.fab_consumption) : '',
      r.gsm           != null ? Number(r.gsm) : '',
    ]);

    const wb = new ExcelJS.Workbook();
    buildFabConsSheet(wb, dataRows);

    const filename = `ROUGH-FAB_CONSUMPTION_MASTER_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[BodyFabricConsumption] Download error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * DELETE /api/admin/body-fabric-consumption/all
 * Wipes every row from body_fabric_consumption.
 */
export const deleteAllBodyFabricConsumption = async (_req: Request, res: Response): Promise<void> => {
  try {
    await prisma.$executeRaw`TRUNCATE TABLE body_fabric_consumption RESTART IDENTITY`;
    console.log('[BodyFabricConsumption] All rows deleted.');
    res.json({ success: true, message: 'All body fabric consumption data deleted.', data: { total: 0, categories: 0 } });
  } catch (error: any) {
    console.error('[BodyFabricConsumption] Delete-all error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ─────────────────────────────── Value Addition Accessories Cost ──────────────

const VAAC_HEADERS = [
  'DIV', 'SUB DIV', 'MAJ CAT',
  'BTN_QTY', 'BTN_RATE', 'BTN_VALUE',
  'ZIP_QTY', 'ZIP_RATE', 'ZIP_VALUE',
  'ELA_QTY', 'ELA_RATE', 'ELA_VALUE',
  'LACE_QTY', 'LACE_RATE', 'LACE_VALUE',
  'DRAW_CORD_QTY', 'DRAW_CORD_RATE', 'DRAW_CORD_VALUE',
  'VELCRO_QTY', 'VELCRO_RATE', 'VELCRO_VALUE',
  'INTERLINING_QTY', 'INTERLINING_RATE', 'INTERLINING_VALUE',
  'TOTAL_VALUE',
];

function buildVaacSheet(wb: any, dataRows: any[]): void {
  const ws = wb.addWorksheet('ACC LIST');

  // Row 1 — group header (matching source format)
  ws.addRow([
    'ACC DETAILS WITH PER PC CONSUMPTION WITH PER PC RATE  (BASIC TRIMS)',
    null, null,
    'BUTTON', null, null,
    'ZIPPER', null, null,
    'ELASTIC', null, null,
    'LACE', null, null,
    'DRAW CORD', null, null,
    'HOOK & LOOP (VELCRO)', null, null,
    'INTERLINING', null, null,
    'TOTAL',
  ]);
  ws.addRow([]); // Row 2 blank
  // Row 3 — column headers
  const headerRow = ws.addRow(VAAC_HEADERS);
  headerRow.eachCell((cell: any) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
    cell.alignment = { horizontal: 'center' };
  });

  for (const row of dataRows) ws.addRow(row);

  ws.columns = [
    { width: 12 }, { width: 14 }, { width: 26 },
    ...Array(21).fill({ width: 14 }),
    { width: 14 },
  ];
}

/**
 * GET /api/admin/value-addition-accessories-cost/status
 */
export const getVaacStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; categories: bigint }[]>`
      SELECT COUNT(*)::bigint                    AS total,
             COUNT(DISTINCT major_category)::bigint AS categories
      FROM value_addition_accessories_cost
    `;
    const r = rows[0] ?? { total: 0n, categories: 0n };
    res.json({ success: true, data: { total: Number(r.total), categories: Number(r.categories) } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/value-addition-accessories-cost/upload
 * Reads the source Excel (headers at row 3, data from row 4).
 * Columns: DIV(1), SUB DIV(2), MAJ CAT(3), then 7×3 accessory columns, TOTAL(25).
 * Truncates and replaces entire table.
 */
export const uploadVaac = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) { res.status(400).json({ success: false, error: 'No file uploaded.' }); return; }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.worksheets[0];
    if (!ws) { res.status(400).json({ success: false, error: 'No worksheets found.' }); return; }

    const cellVal = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };
    const num = (s: string) => { const n = parseFloat(s); return s === '' || isNaN(n) ? null : n; };

    type VaacRow = {
      division: string | null; sub_division: string | null; major_category: string;
      btn_qty: number|null; btn_rate: number|null; btn_value: number|null;
      zip_qty: number|null; zip_rate: number|null; zip_value: number|null;
      ela_qty: number|null; ela_rate: number|null; ela_value: number|null;
      lace_qty: number|null; lace_rate: number|null; lace_value: number|null;
      draw_cord_qty: number|null; draw_cord_rate: number|null; draw_cord_value: number|null;
      velcro_qty: number|null; velcro_rate: number|null; velcro_value: number|null;
      interlining_qty: number|null; interlining_rate: number|null; interlining_value: number|null;
      total_value: number|null;
    };

    const dataRows: VaacRow[] = [];
    const seen = new Set<string>();
    let skipped = 0;

    // Source file: row 1 = group header, row 2 = blank, row 3 = col headers, data from row 4
    for (let r = 4; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const div    = cellVal(row, 1);
      const sub    = cellVal(row, 2);
      const majCat = cellVal(row, 3);
      if (!majCat) { skipped++; continue; }

      const key = `${div}|${sub}|${majCat}`;
      if (seen.has(key)) { skipped++; continue; }
      seen.add(key);

      dataRows.push({
        division: div || null, sub_division: sub || null, major_category: majCat,
        btn_qty:  num(cellVal(row, 4)),  btn_rate:  num(cellVal(row, 5)),  btn_value:  num(cellVal(row, 6)),
        zip_qty:  num(cellVal(row, 7)),  zip_rate:  num(cellVal(row, 8)),  zip_value:  num(cellVal(row, 9)),
        ela_qty:  num(cellVal(row, 10)), ela_rate:  num(cellVal(row, 11)), ela_value:  num(cellVal(row, 12)),
        lace_qty: num(cellVal(row, 13)), lace_rate: num(cellVal(row, 14)), lace_value: num(cellVal(row, 15)),
        draw_cord_qty:   num(cellVal(row, 16)), draw_cord_rate:   num(cellVal(row, 17)), draw_cord_value:   num(cellVal(row, 18)),
        velcro_qty:      num(cellVal(row, 19)), velcro_rate:      num(cellVal(row, 20)), velcro_value:      num(cellVal(row, 21)),
        interlining_qty: num(cellVal(row, 22)), interlining_rate: num(cellVal(row, 23)), interlining_value: num(cellVal(row, 24)),
        total_value: num(cellVal(row, 25)),
      });
    }

    const total = dataRows.length;
    const categories = new Set(dataRows.map(r => r.major_category)).size;

    const BATCH = 500;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`TRUNCATE TABLE value_addition_accessories_cost RESTART IDENTITY`;
      for (let i = 0; i < dataRows.length; i += BATCH) {
        const batch = dataRows.slice(i, i + BATCH);
        await tx.$executeRaw`
          INSERT INTO value_addition_accessories_cost
            (division, sub_division, major_category,
             btn_qty, btn_rate, btn_value,
             zip_qty, zip_rate, zip_value,
             ela_qty, ela_rate, ela_value,
             lace_qty, lace_rate, lace_value,
             draw_cord_qty, draw_cord_rate, draw_cord_value,
             velcro_qty, velcro_rate, velcro_value,
             interlining_qty, interlining_rate, interlining_value,
             total_value)
          SELECT v.division, v.sub_division, v.major_category,
                 v.btn_qty::numeric, v.btn_rate::numeric, v.btn_value::numeric,
                 v.zip_qty::numeric, v.zip_rate::numeric, v.zip_value::numeric,
                 v.ela_qty::numeric, v.ela_rate::numeric, v.ela_value::numeric,
                 v.lace_qty::numeric, v.lace_rate::numeric, v.lace_value::numeric,
                 v.draw_cord_qty::numeric, v.draw_cord_rate::numeric, v.draw_cord_value::numeric,
                 v.velcro_qty::numeric, v.velcro_rate::numeric, v.velcro_value::numeric,
                 v.interlining_qty::numeric, v.interlining_rate::numeric, v.interlining_value::numeric,
                 v.total_value::numeric
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
            AS v(division text, sub_division text, major_category text,
                 btn_qty text, btn_rate text, btn_value text,
                 zip_qty text, zip_rate text, zip_value text,
                 ela_qty text, ela_rate text, ela_value text,
                 lace_qty text, lace_rate text, lace_value text,
                 draw_cord_qty text, draw_cord_rate text, draw_cord_value text,
                 velcro_qty text, velcro_rate text, velcro_value text,
                 interlining_qty text, interlining_rate text, interlining_value text,
                 total_value text)
        `;
      }
    }, { timeout: 5 * 60 * 1000 });

    console.log(`[VAAC] Done — ${total} rows across ${categories} major categories; ${skipped} skipped.`);
    res.json({ success: true, message: `Uploaded ${total} rows across ${categories} major categories (${skipped} skipped).`, data: { total, categories } });
  } catch (error: any) {
    console.error('[VAAC] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/value-addition-accessories-cost/template
 */
export const downloadVaacTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    buildVaacSheet(wb, []);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="VAL_ADD_ACC_COST_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/value-addition-accessories-cost/download
 */
export const downloadVaacData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const dbRows: any[] = await prisma.$queryRaw`
      SELECT division, sub_division, major_category,
             btn_qty, btn_rate, btn_value,
             zip_qty, zip_rate, zip_value,
             ela_qty, ela_rate, ela_value,
             lace_qty, lace_rate, lace_value,
             draw_cord_qty, draw_cord_rate, draw_cord_value,
             velcro_qty, velcro_rate, velcro_value,
             interlining_qty, interlining_rate, interlining_value,
             total_value
      FROM value_addition_accessories_cost
      ORDER BY division, sub_division, major_category
    `;

    const n = (v: any) => v != null ? Number(v) : '';
    const dataRows = dbRows.map((r) => [
      r.division ?? '', r.sub_division ?? '', r.major_category ?? '',
      n(r.btn_qty), n(r.btn_rate), n(r.btn_value),
      n(r.zip_qty), n(r.zip_rate), n(r.zip_value),
      n(r.ela_qty), n(r.ela_rate), n(r.ela_value),
      n(r.lace_qty), n(r.lace_rate), n(r.lace_value),
      n(r.draw_cord_qty), n(r.draw_cord_rate), n(r.draw_cord_value),
      n(r.velcro_qty), n(r.velcro_rate), n(r.velcro_value),
      n(r.interlining_qty), n(r.interlining_rate), n(r.interlining_value),
      n(r.total_value),
    ]);

    const wb = new ExcelJS.Workbook();
    buildVaacSheet(wb, dataRows);

    const filename = `VAL_ADD_ACC_COST_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const lookupVaacTotalValue = async (req: Request, res: Response): Promise<void> => {
  try {
    const majorCategory = (req.query.majorCategory as string | undefined)?.trim();
    if (!majorCategory) {
      res.status(400).json({ success: false, error: 'majorCategory is required' });
      return;
    }
    const rows = await prisma.$queryRaw<{ total_value: string | null }[]>(
      Prisma.sql`
        SELECT total_value
        FROM value_addition_accessories_cost
        WHERE LOWER(major_category) = LOWER(${majorCategory})
        LIMIT 1
      `
    );
    const totalValue = rows[0]?.total_value != null ? Number(rows[0].total_value) : null;
    res.json({ success: true, data: { totalValue } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// ─────────────────────────────── Major Category Details ──────────────────────

const MCD_HEADERS = ['SEG', 'DIV', 'SUB DIV', 'MAJ CAT', 'MC CODE', 'MC DES', 'HSN CODE', 'MC STATUS'];

function buildMcdSheet(wb: any, dataRows: any[][]): any {
  const ExcelJS = require('exceljs');
  const ws = wb.addWorksheet('MAJ CAT DETAILS');

  // Row 1: title
  ws.getRow(1).getCell(1).value = 'MAJOR CATEGORY DETAILS MASTER';
  ws.getRow(1).getCell(1).font = { bold: true, size: 14 };

  // Row 2: blank
  // Row 3: headers
  const headerRow = ws.getRow(3);
  MCD_HEADERS.forEach((h, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = h;
    cell.font = { bold: true };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE699' } };
    cell.border = {
      top: { style: 'thin' }, bottom: { style: 'thin' },
      left: { style: 'thin' }, right: { style: 'thin' },
    };
  });

  // Data rows from row 4
  dataRows.forEach((row, ri) => {
    const wsRow = ws.getRow(ri + 4);
    row.forEach((val, ci) => { wsRow.getCell(ci + 1).value = val ?? ''; });
  });

  ws.columns = [
    { width: 10 }, { width: 14 }, { width: 18 }, { width: 30 },
    { width: 14 }, { width: 30 }, { width: 14 }, { width: 14 },
  ];
  return ws;
}

export const getMcdStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; categories: bigint }[]>`
      SELECT COUNT(*)::bigint AS total,
             COUNT(DISTINCT maj_cat)::bigint AS categories
      FROM major_category_details
    `;
    const r = rows[0] ?? { total: 0n, categories: 0n };
    res.json({ success: true, data: { total: Number(r.total), categories: Number(r.categories) } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const downloadMcdTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    buildMcdSheet(wb, []);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="MAJOR_CATEGORY_DETAILS_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const downloadMcdData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const dbRows: any[] = await prisma.$queryRaw`
      SELECT seg, div, sub_div, maj_cat, mc_code, mc_des, hsn_code, mc_status
      FROM major_category_details
      ORDER BY div, sub_div, maj_cat
    `;
    const dataRows = dbRows.map((r) => [
      r.seg ?? '', r.div ?? '', r.sub_div ?? '', r.maj_cat ?? '',
      r.mc_code ?? '', r.mc_des ?? '', r.hsn_code ?? '', r.mc_status ?? '',
    ]);
    const wb = new ExcelJS.Workbook();
    buildMcdSheet(wb, dataRows);
    const filename = `MAJOR_CATEGORY_DETAILS_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const uploadMcd = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) { res.status(400).json({ success: false, error: 'No file uploaded' }); return; }
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer);
    const ws = wb.worksheets[0];
    if (!ws) { res.status(400).json({ success: false, error: 'No worksheet found' }); return; }

    const dataRows: { seg: string; div: string; sub_div: string; maj_cat: string; mc_code: string; mc_des: string; hsn_code: string; mc_status: string }[] = [];
    ws.eachRow((row: any, rowNumber: number) => {
      if (rowNumber < 4) return; // skip title + blank + header
      const seg     = String(row.getCell(1).value ?? '').trim();
      const div     = String(row.getCell(2).value ?? '').trim();
      const subDiv  = String(row.getCell(3).value ?? '').trim();
      const majCat  = String(row.getCell(4).value ?? '').trim();
      const mcCode  = String(row.getCell(5).value ?? '').trim();
      const mcDes   = String(row.getCell(6).value ?? '').trim();
      const hsnCode = String(row.getCell(7).value ?? '').trim();
      const mcStatus = String(row.getCell(8).value ?? '').trim();
      if (!majCat && !mcCode) return; // skip empty rows
      dataRows.push({ seg, div, sub_div: subDiv, maj_cat: majCat, mc_code: mcCode, mc_des: mcDes, hsn_code: hsnCode, mc_status: mcStatus });
    });

    if (dataRows.length === 0) { res.status(400).json({ success: false, error: 'No data rows found (data must start at row 4)' }); return; }

    const BATCH = 500;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`TRUNCATE TABLE major_category_details RESTART IDENTITY`;
      for (let i = 0; i < dataRows.length; i += BATCH) {
        const batch = dataRows.slice(i, i + BATCH);
        await tx.$executeRaw`
          INSERT INTO major_category_details (seg, div, sub_div, maj_cat, mc_code, mc_des, hsn_code, mc_status)
          SELECT r.seg, r.div, r.sub_div, r.maj_cat, r.mc_code, r.mc_des, r.hsn_code, r.mc_status
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
            AS r(seg text, div text, sub_div text, maj_cat text, mc_code text, mc_des text, hsn_code text, mc_status text)
        `;
      }
    });

    res.json({ success: true, data: { inserted: dataRows.length } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// ── Admin › Hierarchy tab: division → sub-division → major category rows ──────
// Row-level add / edit / activate-deactivate on major_category_details
// (mc_status 'ACT' = active, 'IN' = inactive). No deletes.

const MCD_SELECT = {
  id: true, seg: true, div: true, subDiv: true, majCat: true,
  mcCode: true, mcDes: true, hsnCode: true, mcStatus: true,
} as const;

const mcdText = (v: unknown, upper = true): string | null => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (!s) return null;
  return upper ? s.toUpperCase() : s;
};

// GET /api/admin/major-category-details/rows
export const getMcdRows = async (_req: Request, res: Response): Promise<void> => {
  const rows = await prisma.majorCategoryDetails.findMany({
    select: MCD_SELECT,
    orderBy: [{ div: 'asc' }, { subDiv: 'asc' }, { majCat: 'asc' }],
  });
  res.json({ success: true, data: rows });
};

// POST /api/admin/major-category-details — body: { div, subDiv, majCat, mcCode?, mcDes?, hsnCode?, seg? }
export const createMcdRow = async (req: Request, res: Response): Promise<void> => {
  const div = mcdText(req.body?.div);
  const subDiv = mcdText(req.body?.subDiv);
  const majCat = mcdText(req.body?.majCat);
  if (!div || !subDiv || !majCat) {
    res.status(400).json({ success: false, error: 'Division, sub-division and major category are required' });
    return;
  }
  const exists = await prisma.majorCategoryDetails.findFirst({
    where: {
      div: { equals: div, mode: 'insensitive' },
      subDiv: { equals: subDiv, mode: 'insensitive' },
      majCat: { equals: majCat, mode: 'insensitive' },
    },
    select: { id: true },
  });
  if (exists) {
    res.status(409).json({ success: false, error: `${majCat} already exists in ${div} / ${subDiv}` });
    return;
  }
  const row = await prisma.majorCategoryDetails.create({
    data: {
      div, subDiv, majCat,
      seg: mcdText(req.body?.seg),
      mcCode: mcdText(req.body?.mcCode),
      mcDes: mcdText(req.body?.mcDes) ?? majCat,
      hsnCode: mcdText(req.body?.hsnCode),
      mcStatus: 'ACT',
    },
    select: MCD_SELECT,
  });
  res.status(201).json({ success: true, data: row });
};

// PUT /api/admin/major-category-details/:id — any of { seg, majCat, mcCode, mcDes, hsnCode, mcStatus }
export const updateMcdRow = async (req: Request, res: Response): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) { res.status(400).json({ success: false, error: 'Invalid id' }); return; }
  const data: Record<string, string | null> = {};
  for (const key of ['seg', 'majCat', 'mcCode', 'mcDes', 'hsnCode'] as const) {
    if (key in (req.body ?? {})) data[key] = mcdText(req.body[key]);
  }
  if ('mcStatus' in (req.body ?? {})) {
    const st = mcdText(req.body.mcStatus);
    if (st !== 'ACT' && st !== 'IN') { res.status(400).json({ success: false, error: "mcStatus must be 'ACT' or 'IN'" }); return; }
    data.mcStatus = st;
  }
  if ('majCat' in data && !data.majCat) { res.status(400).json({ success: false, error: 'Major category cannot be empty' }); return; }
  if (Object.keys(data).length === 0) { res.status(400).json({ success: false, error: 'Nothing to update' }); return; }
  try {
    const row = await prisma.majorCategoryDetails.update({ where: { id }, data, select: MCD_SELECT });
    res.json({ success: true, data: row });
  } catch {
    res.status(404).json({ success: false, error: 'Row not found' });
  }
};

// PUT /api/admin/major-category-details/rename — { level: 'div' | 'subDiv', from, to, div? }
// Renames a division (all its rows) or a sub-division within a division.
export const renameMcdGroup = async (req: Request, res: Response): Promise<void> => {
  const { level } = req.body ?? {};
  const from = mcdText(req.body?.from);
  const to = mcdText(req.body?.to);
  if ((level !== 'div' && level !== 'subDiv') || !from || !to) {
    res.status(400).json({ success: false, error: "level ('div' | 'subDiv'), from and to are required" });
    return;
  }
  let count = 0;
  if (level === 'div') {
    ({ count } = await prisma.majorCategoryDetails.updateMany({ where: { div: from }, data: { div: to } }));
  } else {
    const div = mcdText(req.body?.div);
    if (!div) { res.status(400).json({ success: false, error: 'div is required to rename a sub-division' }); return; }
    ({ count } = await prisma.majorCategoryDetails.updateMany({ where: { div, subDiv: from }, data: { subDiv: to } }));
  }
  res.json({ success: true, data: { updated: count } });
};

// ═══════════════════════════════════════════════════════════════════════════════
// GM MAJOR CATEGORY DETAILS (gm_major_category_details)
// Columns: id, seg, div, sub_div, maj_cat_nm, mc_cd, maj_cat_desc, mj_status,
//          archetype, archetype_nm, family_code, family_name, status, hsn_cd, created_at
// hsn_cd is sent to SAP as HSN_CODE; GM submit is blocked without it.
// ═══════════════════════════════════════════════════════════════════════════════

const GM_MCT_META_FILE = path.join(__dirname, '../../data/gm-mct-meta.json');

interface GmMctJob {
  status: 'PENDING' | 'PROCESSING' | 'DONE' | 'FAILED';
  progress: number;
  phase: string;
  error?: string;
  meta?: Record<string, unknown>;
}
const gmMctJobs = new Map<string, GmMctJob>();
const expireGmMctJob = (jobId: string) => setTimeout(() => gmMctJobs.delete(jobId), 30 * 60 * 1000);

export const getGMMajCatDetailsStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; categories: bigint; family_codes: bigint }[]>`
      SELECT COUNT(*)::bigint                         AS total,
             COUNT(DISTINCT maj_cat_nm)::bigint        AS categories,
             COUNT(DISTINCT family_code)::bigint       AS family_codes
      FROM gm_major_category_details
    `;
    const r = rows[0] ?? { total: 0n, categories: 0n, family_codes: 0n };
    let fileMeta: Record<string, unknown> = {};
    try { fileMeta = JSON.parse(fs.readFileSync(GM_MCT_META_FILE, 'utf-8')); } catch { /* no file yet */ }
    res.json({
      success: true,
      data: {
        ...fileMeta,
        total: Number(r.total),
        categoriesCount: Number(r.categories),
        familyCodesCount: Number(r.family_codes),
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const downloadGMMajCatDetailsTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('GM_MCT');

    // Row 1 — title
    ws.mergeCells('A1:M1');
    const titleCell = ws.getCell('A1');
    titleCell.value = 'GM Major Category Details Template';
    titleCell.font = { bold: true, size: 13 };
    titleCell.alignment = { horizontal: 'center' };
    ws.getRow(1).height = 22;

    // Row 2 — headers (required cols highlighted green: seg, div, sub_div, maj_cat_nm, hsn_cd)
    const headers = ['seg', 'div', 'sub_div', 'maj_cat_nm', 'mc_cd', 'maj_cat_desc', 'mj_status', 'archetype', 'archetype_nm', 'family_code', 'family_name', 'status', 'hsn_cd'];
    const requiredCols = new Set([1, 2, 3, 4, 13]); // 1-based
    const headerRow = ws.addRow(headers);
    headerRow.eachCell((cell: any, col: number) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = {
        type: 'pattern', pattern: 'solid',
        fgColor: { argb: requiredCols.has(col) ? 'FF2E7D32' : 'FF1565C0' },
      };
      cell.alignment = { horizontal: 'center' };
    });

    // Sample rows
    ws.addRow(['GENERAL', 'GM', 'GM-HOME', 'GM_BEDSHEET', 'GMBS001', 'Bed Sheet', 'ACT', 'HOME_TEXTILE', 'Home Textile', 'GM_BRAND', 'Brand', 'ACT', '630499']);
    ws.addRow(['GENERAL', 'GM', 'GM-HOME', 'GM_BEDSHEET', 'GMBS001', 'Bed Sheet', 'ACT', 'HOME_TEXTILE', 'Home Textile', 'GM_SIZE', 'Size', 'ACT', '630499']);
    ws.addRow(['GENERAL', 'GM', 'GM-KITCHEN', 'GM_COOKWARE', 'GMCK001', 'Cookware', 'ACT', 'KITCHEN', 'Kitchen', 'GM_BRAND', 'Brand', 'ACT', '761510']);
    // hsn_cd as text so leading zeros / 8-digit codes stay as typed.
    ws.getColumn(13).numFmt = '@';

    ws.columns = [
      { width: 12 }, { width: 10 }, { width: 14 }, { width: 20 }, { width: 12 },
      { width: 20 }, { width: 12 }, { width: 16 }, { width: 18 }, { width: 18 },
      { width: 18 }, { width: 10 }, { width: 12 },
    ];

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="GM_MCT_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const downloadGMMajCatDetailsData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const rows = await prisma.$queryRaw<{
      seg: string | null; div: string | null; sub_div: string | null; maj_cat_nm: string | null;
      mc_cd: string | null; maj_cat_desc: string | null; mj_status: string | null;
      archetype: string | null; archetype_nm: string | null;
      family_code: string | null; family_name: string | null; status: string | null;
      hsn_cd: string | null;
    }[]>`
      SELECT seg, div, sub_div, maj_cat_nm, mc_cd, maj_cat_desc, mj_status,
             archetype, archetype_nm, family_code, family_name, status, hsn_cd
      FROM gm_major_category_details
      ORDER BY div, sub_div, maj_cat_nm, family_code
    `;

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('GM_MCT');
    const headers = ['seg', 'div', 'sub_div', 'maj_cat_nm', 'mc_cd', 'maj_cat_desc', 'mj_status', 'archetype', 'archetype_nm', 'family_code', 'family_name', 'status', 'hsn_cd'];
    const headerRow = ws.addRow(headers);
    headerRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
    });

    for (const r of rows) {
      ws.addRow([r.seg, r.div, r.sub_div, r.maj_cat_nm, r.mc_cd, r.maj_cat_desc, r.mj_status, r.archetype, r.archetype_nm, r.family_code, r.family_name, r.status, r.hsn_cd]);
    }

    ws.columns = [
      { width: 12 }, { width: 10 }, { width: 14 }, { width: 20 }, { width: 12 },
      { width: 20 }, { width: 12 }, { width: 16 }, { width: 18 }, { width: 18 },
      { width: 18 }, { width: 10 }, { width: 12 },
    ];

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const today = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Disposition', `attachment; filename="GM_MCT_${today}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const uploadGMMajCatDetails = async (req: Request, res: Response): Promise<void> => {
  if (!req.file) { res.status(400).json({ success: false, error: 'No file uploaded.' }); return; }

  const jobId = `gm-mct-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const job: GmMctJob = { status: 'PENDING', progress: 0, phase: 'Queued' };
  gmMctJobs.set(jobId, job);
  expireGmMctJob(jobId);

  res.status(202).json({ success: true, jobId });

  // Background processing
  (async () => {
    try {
      job.status = 'PROCESSING';
      job.phase = 'Parsing Excel…';
      job.progress = 5;

      const ExcelJS = require('exceljs');
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(req.file!.buffer);

      // Accept first sheet regardless of name
      const ws = wb.worksheets[0];
      if (!ws) throw new Error('Excel file has no worksheets.');

      // Find header row — look for a row containing 'maj_cat_nm' or 'div'
      let headerRowNum = 1;
      ws.eachRow((row: any, rowNum: number) => {
        const vals = (row.values as any[]).map((v: any) => String(v ?? '').trim().toLowerCase());
        if (vals.includes('maj_cat_nm') || vals.includes('div')) headerRowNum = rowNum;
      });

      const headerRow = ws.getRow(headerRowNum);
      const colIndex: Record<string, number> = {};
      (headerRow.values as any[]).forEach((v: any, i: number) => {
        if (v) colIndex[String(v).trim().toLowerCase()] = i;
      });

      const col = (row: any, name: string): string | null => {
        const idx = colIndex[name];
        if (idx == null) return null;
        const v = row.values[idx];
        return v != null ? String(v).trim() || null : null;
      };

      const dataRows: Array<{
        seg: string | null; div: string | null; sub_div: string | null; maj_cat_nm: string | null;
        mc_cd: string | null; maj_cat_desc: string | null; mj_status: string | null;
        archetype: string | null; archetype_nm: string | null;
        family_code: string | null; family_name: string | null; status: string | null;
        hsn_cd: string | null;
      }> = [];
      let skipped = 0;

      ws.eachRow((row: any, rowNum: number) => {
        if (rowNum <= headerRowNum) return;
        const seg = col(row, 'seg');
        const div = col(row, 'div');
        const sub_div = col(row, 'sub_div');
        const maj_cat_nm = col(row, 'maj_cat_nm');
        if (!div || !sub_div || !maj_cat_nm) { skipped++; return; }
        dataRows.push({
          seg, div, sub_div, maj_cat_nm,
          mc_cd: col(row, 'mc_cd'),
          maj_cat_desc: col(row, 'maj_cat_desc'),
          mj_status: col(row, 'mj_status'),
          archetype: col(row, 'archetype'),
          archetype_nm: col(row, 'archetype_nm'),
          family_code: col(row, 'family_code'),
          family_name: col(row, 'family_name'),
          status: col(row, 'status'),
          hsn_cd: col(row, 'hsn_cd'),
        });
      });

      job.phase = `Parsed ${dataRows.length} rows — writing to DB…`;
      job.progress = 40;

      const BATCH = 2000;
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`TRUNCATE TABLE gm_major_category_details RESTART IDENTITY`;
        for (let i = 0; i < dataRows.length; i += BATCH) {
          const batch = dataRows.slice(i, i + BATCH);
          await tx.$executeRaw`
            INSERT INTO gm_major_category_details
              (seg, div, sub_div, maj_cat_nm, mc_cd, maj_cat_desc, mj_status, archetype, archetype_nm, family_code, family_name, status, hsn_cd)
            SELECT r.seg, r.div, r.sub_div, r.maj_cat_nm, r.mc_cd, r.maj_cat_desc, r.mj_status,
                   r.archetype, r.archetype_nm, r.family_code, r.family_name, r.status, r.hsn_cd
            FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
              AS r(seg text, div text, sub_div text, maj_cat_nm text, mc_cd text, maj_cat_desc text,
                   mj_status text, archetype text, archetype_nm text, family_code text, family_name text, status text,
                   hsn_cd text)
          `;
          job.progress = 40 + Math.round(((i + batch.length) / dataRows.length) * 55);
        }
      });

      const categories = new Set(dataRows.map((r) => r.maj_cat_nm).filter(Boolean)).size;
      const familyCodes = new Set(dataRows.map((r) => r.family_code).filter(Boolean)).size;
      const meta = {
        uploadedAt: new Date().toISOString(),
        fileName: req.file!.originalname,
        totalRows: dataRows.length,
        skippedRows: skipped,
        categoriesCount: categories,
        familyCodesCount: familyCodes,
      };
      try {
        fs.mkdirSync(path.dirname(GM_MCT_META_FILE), { recursive: true });
        fs.writeFileSync(GM_MCT_META_FILE, JSON.stringify(meta));
      } catch { /* non-fatal */ }

      job.status = 'DONE';
      job.progress = 100;
      job.phase = 'Complete';
      job.meta = meta;
    } catch (err: any) {
      job.status = 'FAILED';
      job.error = err?.message ?? 'Unknown error';
      job.phase = 'Failed';
    }
  })();
};

export const getGMMajCatDetailsUploadStatus = async (req: Request, res: Response): Promise<void> => {
  const { jobId } = req.params;
  const job = gmMctJobs.get(jobId);
  if (!job) { res.status(404).json({ success: false, error: 'Job not found or expired.' }); return; }
  res.json({ success: true, jobId, ...job });
};

// ─────────────────────────────── Precise Body Article Consumption ─────────────

const PBAC_WIDTH_COLS = [15,16,17,18,19,42,43,44,46,48,50,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72,73,74,76,78,82,92,94,96];

const PBAC_ATTR_HEADERS = [
  'M_NECK_TYPE','M_NECK_STYLE','M_COLLAR_TYPE','M_COLLAR_STYLE',
  'M_SLEEVES_MAIN_STYLE','M_SLEEVE_FOLD','M_PLACKET',
  'M_BLT_TYPE','M_BLT_STYLE','M_BTM_FOLD','M_POCKET',
  'M_NO_OF_POCKET','M_EXTRA_POCKET','M_LENGTH','M_FIT','BODY STYLE',
];

const PBAC_ALL_HEADERS = [
  'DIVISION','SUB_DIVISION','MAJOR_CATEGORY','MACRO BODY DESCRIPTION','MICRO BODY ARTTICLE NUMBER',
  ...PBAC_ATTR_HEADERS,
  'CUTTING_VALUE','STITCHING_SAM','SAM_VAL','ST. VAL','IRONING_SAM','FINISHING_SAM','FINISHIG_COST','total CMP COST',
  ...PBAC_WIDTH_COLS.map(String),
];

/**
 * GET /api/admin/precise-body-article/status
 */
export const getPreciseBodyArticleStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; categories: bigint }[]>`
      SELECT COUNT(*)::bigint                       AS total,
             COUNT(DISTINCT major_category)::bigint AS categories
      FROM public.precise_body_article_consumption
    `;
    const r = rows[0] ?? { total: 0n, categories: 0n };
    res.json({ success: true, data: { total: Number(r.total), categories: Number(r.categories) } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/precise-body-article/template
 * Downloads a blank Excel template matching the source upload format.
 */
export const downloadPreciseBodyArticleTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet1');

    // Rows 1-3: title / empty
    ws.addRow(['MAJ CAT WISE BODY MASTER & CONSUMPTION MASTER']);
    ws.addRow([]);
    ws.addRow([]);

    // Row 4: headers
    const hRow = ws.addRow(PBAC_ALL_HEADERS);
    hRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    // Row 5: empty (matches source)
    ws.addRow([]);

    ws.columns = [
      { width: 12 }, { width: 14 }, { width: 26 }, { width: 60 }, { width: 24 },
      ...Array(16).fill({ width: 18 }),
      ...Array(8).fill({ width: 14 }),
      ...Array(PBAC_WIDTH_COLS.length).fill({ width: 10 }),
    ];

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="PRECISE_BODY_ARTICLE_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[PreciseBodyArticle] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/admin/precise-body-article/upload
 * Reads from the standard body article consumption Excel format.
 * Headers at row 4, data from row 6. Truncates and replaces entire table.
 */
export const uploadPreciseBodyArticle = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) { res.status(400).json({ success: false, error: 'No file uploaded.' }); return; }

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    const ws = wb.worksheets[0];
    if (!ws) { res.status(400).json({ success: false, error: 'No worksheets found.' }); return; }

    const cell = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };

    const toStr = (s: string): string | null => (s === '' || s === '-') ? null : s;
    const toDec = (s: string): number | null => {
      if (s === '' || s === '-') return null;
      const n = parseFloat(s);
      return isNaN(n) ? null : n;
    };

    // Build column index from header row (row 4)
    const headerRow = ws.getRow(4);
    const colIdx: Record<string, number> = {};
    for (let c = 1; c <= 200; c++) {
      const h = cell(headerRow, c);
      if (h) colIdx[h] = c;
    }

    type PbacRow = Record<string, string | number | null>;
    const rows: PbacRow[] = [];

    // Data starts at row 6 (row 5 is empty in source file)
    for (let r = 5; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const div    = cell(row, colIdx['DIVISION']   ?? 1);
      const majCat = cell(row, colIdx['MAJOR_CATEGORY'] ?? 3);
      const desc   = cell(row, colIdx['MACRO BODY DESCRIPTION'] ?? 4);
      if (!majCat && !div && !desc) continue;
      if (!majCat) continue;

      const record: PbacRow = {
        division:               div || null,
        sub_division:           cell(row, colIdx['SUB_DIVISION']              ?? 2) || null,
        major_category:         majCat,
        macro_body_description: desc || '',
        micro_body_article_number: cell(row, colIdx['MICRO BODY ARTTICLE NUMBER'] ?? 5) || '',
        m_neck_type:          toStr(cell(row, colIdx['M_NECK_TYPE']          ?? 0)),
        m_neck_style:         toStr(cell(row, colIdx['M_NECK_STYLE']         ?? 0)),
        m_collar_type:        toStr(cell(row, colIdx['M_COLLAR_TYPE']        ?? 0)),
        m_collar_style:       toStr(cell(row, colIdx['M_COLLAR_STYLE']       ?? 0)),
        m_sleeves_main_style: toStr(cell(row, colIdx['M_SLEEVES_MAIN_STYLE'] ?? 0)),
        m_sleeve_fold:        toStr(cell(row, colIdx['M_SLEEVE_FOLD']        ?? 0)),
        m_placket:            toStr(cell(row, colIdx['M_PLACKET']            ?? 0)),
        m_blt_type:           toStr(cell(row, colIdx['M_BLT_TYPE']           ?? 0)),
        m_blt_style:          toStr(cell(row, colIdx['M_BLT_STYLE']          ?? 0)),
        m_btm_fold:           toStr(cell(row, colIdx['M_BTM_FOLD']           ?? 0)),
        m_pocket:             toStr(cell(row, colIdx['M_POCKET']             ?? 0)),
        m_no_of_pocket:       toStr(cell(row, colIdx['M_NO_OF_POCKET']       ?? 0)),
        m_extra_pocket:       toStr(cell(row, colIdx['M_EXTRA_POCKET']       ?? 0)),
        m_length:             toStr(cell(row, colIdx['M_LENGTH']             ?? 0)),
        m_fit:                toStr(cell(row, colIdx['M_FIT']                ?? 0)),
        body_style:           toStr(cell(row, colIdx['BODY STYLE']           ?? 0)),
        cutting_value:        toDec(cell(row, colIdx['CUTTING_VALUE']        ?? 0)),
        stitching_sam:        toDec(cell(row, colIdx['STITCHING_SAM']        ?? 0)),
        sam_val:              toDec(cell(row, colIdx['SAM_VAL']              ?? 0)),
        st_val:               toDec(cell(row, colIdx['ST. VAL']              ?? 0)),
        ironing_sam:          toDec(cell(row, colIdx['IRONING_SAM']          ?? 0)),
        finishing_sam:        toDec(cell(row, colIdx['FINISHING_SAM']        ?? 0)),
        finishig_cost:        toDec(cell(row, colIdx['FINISHIG_COST']        ?? 0)),
        total_cmp_cost:       toDec(cell(row, colIdx['total CMP COST']       ?? 0)),
      };

      for (const w of PBAC_WIDTH_COLS) {
        const ci = colIdx[String(w)] ?? 0;
        record[`width_${w}`] = ci ? toDec(cell(row, ci)) : null;
      }

      rows.push(record);
    }

    const total      = rows.length;
    const categories = new Set(rows.map(r => r.major_category)).size;
    const BATCH      = 500;

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`TRUNCATE TABLE public.precise_body_article_consumption RESTART IDENTITY`;
      for (let i = 0; i < rows.length; i += BATCH) {
        const batch = rows.slice(i, i + BATCH);
        await tx.$executeRaw`
          INSERT INTO public.precise_body_article_consumption
            (division, sub_division, major_category, macro_body_description, micro_body_article_number,
             m_neck_type, m_neck_style, m_collar_type, m_collar_style, m_sleeves_main_style,
             m_sleeve_fold, m_placket, m_blt_type, m_blt_style, m_btm_fold, m_pocket,
             m_no_of_pocket, m_extra_pocket, m_length, m_fit, body_style,
             cutting_value, stitching_sam, sam_val, st_val, ironing_sam, finishing_sam, finishig_cost, total_cmp_cost,
             width_15, width_16, width_17, width_18, width_19, width_42, width_43, width_44, width_46, width_48, width_50,
             width_53, width_54, width_55, width_56, width_57, width_58, width_59, width_60, width_61, width_62, width_63,
             width_64, width_65, width_66, width_67, width_68, width_69, width_70, width_71, width_72, width_73, width_74,
             width_76, width_78, width_82, width_92, width_94, width_96,
             created_at, updated_at)
          SELECT
            v.division, v.sub_division, v.major_category, v.macro_body_description, v.micro_body_article_number,
            v.m_neck_type, v.m_neck_style, v.m_collar_type, v.m_collar_style, v.m_sleeves_main_style,
            v.m_sleeve_fold, v.m_placket, v.m_blt_type, v.m_blt_style, v.m_btm_fold, v.m_pocket,
            v.m_no_of_pocket, v.m_extra_pocket, v.m_length, v.m_fit, v.body_style,
            v.cutting_value::numeric, v.stitching_sam::numeric, v.sam_val::numeric, v.st_val::numeric,
            v.ironing_sam::numeric, v.finishing_sam::numeric, v.finishig_cost::numeric, v.total_cmp_cost::numeric,
            v.width_15::numeric, v.width_16::numeric, v.width_17::numeric, v.width_18::numeric, v.width_19::numeric,
            v.width_42::numeric, v.width_43::numeric, v.width_44::numeric, v.width_46::numeric, v.width_48::numeric, v.width_50::numeric,
            v.width_53::numeric, v.width_54::numeric, v.width_55::numeric, v.width_56::numeric, v.width_57::numeric, v.width_58::numeric,
            v.width_59::numeric, v.width_60::numeric, v.width_61::numeric, v.width_62::numeric, v.width_63::numeric,
            v.width_64::numeric, v.width_65::numeric, v.width_66::numeric, v.width_67::numeric, v.width_68::numeric,
            v.width_69::numeric, v.width_70::numeric, v.width_71::numeric, v.width_72::numeric, v.width_73::numeric,
            v.width_74::numeric, v.width_76::numeric, v.width_78::numeric, v.width_82::numeric, v.width_92::numeric,
            v.width_94::numeric, v.width_96::numeric,
            NOW(), NOW()
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS v(
            division text, sub_division text, major_category text, macro_body_description text, micro_body_article_number text,
            m_neck_type text, m_neck_style text, m_collar_type text, m_collar_style text, m_sleeves_main_style text,
            m_sleeve_fold text, m_placket text, m_blt_type text, m_blt_style text, m_btm_fold text, m_pocket text,
            m_no_of_pocket text, m_extra_pocket text, m_length text, m_fit text, body_style text,
            cutting_value text, stitching_sam text, sam_val text, st_val text, ironing_sam text, finishing_sam text, finishig_cost text, total_cmp_cost text,
            width_15 text, width_16 text, width_17 text, width_18 text, width_19 text, width_42 text, width_43 text, width_44 text, width_46 text, width_48 text, width_50 text,
            width_53 text, width_54 text, width_55 text, width_56 text, width_57 text, width_58 text, width_59 text, width_60 text, width_61 text, width_62 text, width_63 text,
            width_64 text, width_65 text, width_66 text, width_67 text, width_68 text, width_69 text, width_70 text, width_71 text, width_72 text, width_73 text, width_74 text,
            width_76 text, width_78 text, width_82 text, width_92 text, width_94 text, width_96 text
          )
        `;
      }
    }, { timeout: 5 * 60 * 1000 });

    console.log(`[PreciseBodyArticle] Done — ${total} rows across ${categories} major categories.`);
    res.json({
      success: true,
      message: `Uploaded ${total} rows across ${categories} major categories.`,
      data: { total, categories },
    });
  } catch (error: any) {
    console.error('[PreciseBodyArticle] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/admin/precise-body-article/download
 * Exports the full precise_body_article_consumption table as Excel
 * in the same format as the source COMPILE SHEET.
 */
export const downloadPreciseBodyArticleData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const ExcelJS = require('exceljs');

    const dbRows: any[] = await prisma.$queryRaw`
      SELECT division, sub_division, major_category, macro_body_description, micro_body_article_number,
             m_neck_type, m_neck_style, m_collar_type, m_collar_style, m_sleeves_main_style,
             m_sleeve_fold, m_placket, m_blt_type, m_blt_style, m_btm_fold, m_pocket,
             m_no_of_pocket, m_extra_pocket, m_length, m_fit, body_style,
             cutting_value, stitching_sam, sam_val, st_val, ironing_sam, finishing_sam, finishig_cost, total_cmp_cost,
             width_15, width_16, width_17, width_18, width_19, width_42, width_43, width_44, width_46, width_48, width_50,
             width_53, width_54, width_55, width_56, width_57, width_58, width_59, width_60, width_61, width_62, width_63,
             width_64, width_65, width_66, width_67, width_68, width_69, width_70, width_71, width_72, width_73, width_74,
             width_76, width_78, width_82, width_92, width_94, width_96
      FROM public.precise_body_article_consumption
      ORDER BY id
    `;

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet1');

    ws.addRow(['MAJ CAT WISE BODY MASTER & CONSUMPTION MASTER']);
    ws.addRow([]);
    ws.addRow([]);

    const hRow = ws.addRow(PBAC_ALL_HEADERS);
    hRow.eachCell((cell: any) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
      cell.alignment = { horizontal: 'center' };
    });

    ws.addRow([]);

    for (const r of dbRows) {
      ws.addRow([
        r.division ?? '', r.sub_division ?? '', r.major_category ?? '',
        r.macro_body_description ?? '', r.micro_body_article_number ?? '',
        r.m_neck_type ?? '-', r.m_neck_style ?? '-', r.m_collar_type ?? '-', r.m_collar_style ?? '-',
        r.m_sleeves_main_style ?? '-', r.m_sleeve_fold ?? '-', r.m_placket ?? '-',
        r.m_blt_type ?? '-', r.m_blt_style ?? '-', r.m_btm_fold ?? '-', r.m_pocket ?? '-',
        r.m_no_of_pocket ?? '-', r.m_extra_pocket ?? '-', r.m_length ?? '-', r.m_fit ?? '-', r.body_style ?? '-',
        r.cutting_value != null ? Number(r.cutting_value) : '',
        r.stitching_sam != null ? Number(r.stitching_sam) : '',
        r.sam_val != null ? Number(r.sam_val) : '',
        r.st_val != null ? Number(r.st_val) : '',
        r.ironing_sam != null ? Number(r.ironing_sam) : '',
        r.finishing_sam != null ? Number(r.finishing_sam) : '',
        r.finishig_cost != null ? Number(r.finishig_cost) : '',
        r.total_cmp_cost != null ? Number(r.total_cmp_cost) : '',
        ...PBAC_WIDTH_COLS.map(w => r[`width_${w}`] != null ? Number(r[`width_${w}`]) : '-'),
      ]);
    }

    ws.columns = [
      { width: 12 }, { width: 14 }, { width: 26 }, { width: 60 }, { width: 24 },
      ...Array(16).fill({ width: 18 }),
      ...Array(8).fill({ width: 14 }),
      ...Array(PBAC_WIDTH_COLS.length).fill({ width: 10 }),
    ];

    const filename = `PRECISE_BODY_ARTICLE_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[PreciseBodyArticle] Download error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ─────────────────────────── Precise Fabric Article Data ───────────────────────────

const PFAD_COL_KEYS = [
  'fabric_article_number', 'fabric_article_description', 'division', 'sub_division',
  'major_category', 'vendor_name', 'vendor_code', 'fabric_rate',
  'm_fab_div', 'm_yarn', 'm_fab_main_mvgr_1', 'm_fab_main_mvgr_2',
  'm_construction', 'm_ounz', 'm_width', 'm_weave_01', 'm_weave_02',
  'm_count', 'm_composition', 'm_finish', 'm_gsm', 'm_lycra',
] as const;

const PFAD_HEADERS = [
  'FABRIC ARTICLE NUMBER', 'FABRIC ARTICLE DESCRIPTION', 'DIVISION', 'SUB DIVISION',
  'MAJOR CATEGORY', 'VENDOR NAME', 'VENDOR CODE', 'FABRIC RATE',
  'M_FAB_DIV', 'M_YARN', 'M_FAB_MAIN_MVGR_1', 'M_FAB_MAIN_MVGR_2',
  'M_CONSTRUCTION', 'M_OUNZ', 'M_WIDTH', 'M_WEAVE_01', 'M_WEAVE_02',
  'M_COUNT', 'M_COMPOSITION', 'M_FINISH', 'M_GSM', 'M_LYCRA',
];

function buildPfadWorkbook(rows: Record<string, any>[]): any {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Precise Fabric Article Data');
  const hRow = ws.addRow(PFAD_HEADERS);
  hRow.eachCell((cell: any) => {
    cell.font = { bold: true };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9EAD3' } };
  });
  for (const r of rows) {
    ws.addRow(PFAD_COL_KEYS.map((c) => r[c] ?? null));
  }
  ws.columns = PFAD_HEADERS.map(() => ({ width: 22 }));
  return wb;
}

/** GET /admin/precise-fabric-article-data/status */
export const getPreciseFabricArticleDataStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; last_created: Date | null }[]>`
      SELECT COUNT(*)::bigint AS total, MAX(created_at) AS last_created
      FROM precise_fabric_article_data
    `;
    const r = rows[0] ?? { total: 0n, last_created: null };
    res.json({
      success: true,
      data: { total: Number(r.total), lastUpdated: r.last_created ? r.last_created.toISOString() : null },
    });
  } catch (error: any) {
    console.error('[PreciseFabricArticleData] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** GET /admin/precise-fabric-article-data/template */
export const downloadPreciseFabricArticleDataTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    const example: Record<string, any> = {
      fabric_article_number: 2111078840,
      fabric_article_description: 'K_PC_TERRY_SLD-2_THRD-20S-280-300-72',
      division: 'K',
      sub_division: 'K_PC',
      major_category: 'K_PC_TERRY',
      vendor_name: 'V2 AFS SAMPLE',
      vendor_code: 700152,
      fabric_rate: 530,
      m_fab_div: 'K',
      m_yarn: 'PC',
      m_fab_main_mvgr_1: 'SLD',
      m_fab_main_mvgr_2: 'SLD',
      m_construction: null,
      m_ounz: null,
      m_width: '72"',
      m_weave_01: 'TRY',
      m_weave_02: '2THRD',
      m_count: '20S',
      m_composition: '67%_C_29%_P_4%_LYC',
      m_finish: 'BIO',
      m_gsm: '280-300',
      m_lycra: '2W_LYC',
    };
    const wb = buildPfadWorkbook([example]);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="PRECISE_FABRIC_ARTICLE_DATA_TEMPLATE.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[PreciseFabricArticleData] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** GET /admin/precise-fabric-article-data/export */
export const exportPreciseFabricArticleData = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.preciseFabricArticleData.findMany({
      orderBy: { fabricArticleNumber: 'asc' },
    });
    // Convert Prisma BigInt/Decimal → plain JS values for ExcelJS
    const data = rows.map((r) => ({
      fabric_article_number:      r.fabricArticleNumber != null ? Number(r.fabricArticleNumber) : null,
      fabric_article_description: r.fabricArticleDescription,
      division:                   r.division,
      sub_division:               r.subDivision,
      major_category:             r.majorCategory,
      vendor_name:                r.vendorName,
      vendor_code:                r.vendorCode,
      fabric_rate:                r.fabricRate != null ? Number(r.fabricRate) : null,
      m_fab_div:                  r.mFabDiv,
      m_yarn:                     r.mYarn,
      m_fab_main_mvgr_1:          r.mFabMainMvgr1,
      m_fab_main_mvgr_2:          r.mFabMainMvgr2,
      m_construction:             r.mConstruction,
      m_ounz:                     r.mOunz,
      m_width:                    r.mWidth,
      m_weave_01:                 r.mWeave01,
      m_weave_02:                 r.mWeave02,
      m_count:                    r.mCount,
      m_composition:              r.mComposition,
      m_finish:                   r.mFinish,
      m_gsm:                      r.mGsm,
      m_lycra:                    r.mLycra,
    }));
    const wb = buildPfadWorkbook(data);
    const filename = `PRECISE_FABRIC_ARTICLE_DATA_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[PreciseFabricArticleData] Export error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** POST /admin/precise-fabric-article-data/upload — replaces the entire table */
export const uploadPreciseFabricArticleData = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) { res.status(400).json({ success: false, error: 'No file uploaded' }); return; }
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer);
    const ws = wb.worksheets[0];
    if (!ws) { res.status(400).json({ success: false, error: 'No worksheet found' }); return; }

    // Locate header row by scanning for FABRIC ARTICLE NUMBER
    let headerRowNum = 0;
    ws.eachRow((row: any, rn: number) => {
      if (headerRowNum) return;
      const vals: any[] = row.values;
      if (vals.some((v: any) => typeof v === 'string' && v.replace(/\s+/g, ' ').trim().toUpperCase() === 'FABRIC ARTICLE NUMBER'))
        headerRowNum = rn;
    });
    if (!headerRowNum) { res.status(400).json({ success: false, error: 'Cannot find FABRIC ARTICLE NUMBER header row' }); return; }

    // Build column-index map (header text → 1-based column index from row.values)
    const colMap: Record<string, number> = {};
    (ws.getRow(headerRowNum).values as any[]).forEach((v: any, i: number) => {
      if (typeof v === 'string') colMap[v.replace(/\s+/g, '_').toUpperCase()] = i;
    });
    const ci = (...names: string[]): number => {
      for (const n of names) if (colMap[n] !== undefined) return colMap[n];
      return -1;
    };

    const toStr = (v: any): string | null => { const s = v == null ? '' : String(v).trim(); return s === '' || s === '-' ? null : s; };
    const toNum = (v: any): number | null => { const n = Number(v); return isNaN(n) ? null : n; };
    const toBig = (v: any): bigint | null => { const n = Number(v); return isNaN(n) ? null : BigInt(Math.round(n)); };

    const inserts: any[] = [];
    ws.eachRow((row: any, rn: number) => {
      if (rn <= headerRowNum) return;
      const v: any[] = row.values;
      const fan = v[ci('FABRIC_ARTICLE_NUMBER')];
      if (fan == null || fan === '') return;
      inserts.push({
        fabricArticleNumber:      toBig(fan),
        fabricArticleDescription: toStr(v[ci('FABRIC_ARTICLE_DESCRIPTION')]),
        division:                 toStr(v[ci('DIVISION')]),
        subDivision:              toStr(v[ci('SUB_DIVISION')]),
        majorCategory:            toStr(v[ci('MAJOR_CATEGORY')]),
        vendorName:               toStr(v[ci('VENDOR_NAME')]),
        vendorCode:               toNum(v[ci('VENDOR_CODE')]),
        fabricRate:               toNum(v[ci('FABRIC_RATE')]),
        mFabDiv:                  toStr(v[ci('M_FAB_DIV')]),
        mYarn:                    toStr(v[ci('M_YARN')]),
        mFabMainMvgr1:            toStr(v[ci('M_FAB_MAIN_MVGR_1')]),
        mFabMainMvgr2:            toStr(v[ci('M_FAB_MAIN_MVGR_2')]),
        mConstruction:            toStr(v[ci('M_CONSTRUCTION')]),
        mOunz:                    toStr(v[ci('M_OUNZ')]),
        mWidth:                   toStr(v[ci('M_WIDTH')]),
        mWeave01:                 toStr(v[ci('M_WEAVE_01')]),
        mWeave02:                 toStr(v[ci('M_WEAVE_02')]),
        mCount:                   toStr(v[ci('M_COUNT')]),
        mComposition:             toStr(v[ci('M_COMPOSITION')]),
        mFinish:                  toStr(v[ci('M_FINISH')]),
        mGsm:                     toStr(v[ci('M_GSM')]),
        mLycra:                   toStr(v[ci('M_LYCRA')]),
      });
    });

    if (inserts.length === 0) { res.status(400).json({ success: false, error: 'No data rows found' }); return; }

    await prisma.$transaction([
      prisma.preciseFabricArticleData.deleteMany({}),
      prisma.preciseFabricArticleData.createMany({ data: inserts }),
    ]);

    res.json({ success: true, data: { inserted: inserts.length } });
  } catch (error: any) {
    console.error('[PreciseFabricArticleData] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};


// ═══════════════════════════════════════════════════════
// FABRIC MAIN MVGR MAPPING (m_fabric_main_mvgr_mapping) — MVGR-1 → MVGR-2
// ═══════════════════════════════════════════════════════

const MVGR_MAPPING_HEADERS = ['MVGR-1', 'MVGR-1 FULL FORM', 'MVGR-2', 'MVGR-2 FULL FORM'];

const writeMvgrMappingSheet = async (res: Response, filename: string, rows: string[][]): Promise<void> => {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('MVGR MAPPING');
  const headerRow = ws.addRow(MVGR_MAPPING_HEADERS);
  headerRow.eachCell((cell: any) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1565C0' } };
    cell.alignment = { horizontal: 'center' };
  });
  for (const r of rows) ws.addRow(r);
  ws.columns = [{ width: 12 }, { width: 22 }, { width: 16 }, { width: 26 }];
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await wb.xlsx.write(res);
  res.end();
};

export const getFabricMainMvgrMappingStatus = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ total: bigint; mvgr1_count: bigint; last_updated: Date | null }[]>`
      SELECT COUNT(*)::bigint AS total,
             COUNT(DISTINCT mvgr1)::bigint AS mvgr1_count,
             MAX(updated_at) AS last_updated
      FROM m_fabric_main_mvgr_mapping
    `;
    const r = rows[0] ?? { total: 0n, mvgr1_count: 0n, last_updated: null };
    res.json({
      success: true,
      data: {
        total: Number(r.total),
        mvgr1Count: Number(r.mvgr1_count),
        lastUpdated: r.last_updated ? r.last_updated.toISOString() : null,
      },
    });
  } catch (error: any) {
    console.error('[FabricMainMvgrMapping] Status error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

export const downloadFabricMainMvgrMappingTemplate = async (_req: Request, res: Response): Promise<void> => {
  try {
    await writeMvgrMappingSheet(res, 'FABRIC_MAIN_MVGR_MAPPING_TEMPLATE.xlsx', [
      ['DNM', 'DNM', 'DNM_CHK', 'DENIM CHECK'],
      ['PRT', 'PRINT', 'PRT_FLRL', 'PRINT FLORAL'],
    ]);
  } catch (error: any) {
    console.error('[FabricMainMvgrMapping] Template error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

export const exportFabricMainMvgrMapping = async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.$queryRaw<{ mvgr1: string; mvgr1_full_form: string | null; mvgr2: string; mvgr2_full_form: string | null }[]>`
      SELECT mvgr1, mvgr1_full_form, mvgr2, mvgr2_full_form
      FROM m_fabric_main_mvgr_mapping
      ORDER BY id
    `;
    await writeMvgrMappingSheet(
      res,
      'FABRIC_MAIN_MVGR_MAPPING_EXPORT.xlsx',
      rows.map((r) => [r.mvgr1, r.mvgr1_full_form ?? '', r.mvgr2, r.mvgr2_full_form ?? '']),
    );
  } catch (error: any) {
    console.error('[FabricMainMvgrMapping] Export error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Accepts the template (MVGR-1, MVGR-1 FULL FORM, MVGR-2, MVGR-2 FULL FORM) and the
// original "MVGR1 AND MVGR2 MAPPING" sheet (title rows, a label column, then
// FAB_MAIN_MVGR-1 | FULL FORM | … | FAB-MAIN-MVGR-2 | FULL FORM). A FULL FORM column
// belongs to the MVGR column before it; the last MVGR-n column wins. Replaces the table.
export const uploadFabricMainMvgrMapping = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
      return;
    }
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);
    const ws = wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ success: false, error: 'No worksheets found in the uploaded Excel file.' });
      return;
    }
    const cellStr = (row: any, c: number): string => {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object' && 'result' in v) v = (v as any).result;
      if (v && typeof v === 'object' && 'text' in v) v = (v as any).text;
      return v == null ? '' : String(v).trim();
    };

    // Header row: first row (of the top 10) with an MVGR-1 and an MVGR-2 column.
    let headerRow = 0;
    const code: Record<1 | 2, number> = { 1: 0, 2: 0 };
    const full: Record<1 | 2, number> = { 1: 0, 2: 0 };
    for (let r = 1; r <= Math.min(10, ws.rowCount) && !headerRow; r++) {
      const row = ws.getRow(r);
      const c1 = { 1: 0, 2: 0 } as Record<1 | 2, number>;
      const f1 = { 1: 0, 2: 0 } as Record<1 | 2, number>;
      let last: 1 | 2 | 0 = 0;
      for (let c = 1; c <= 15; c++) {
        const h = cellStr(row, c).toUpperCase();
        if (!h) continue;
        if (h.includes('FULL')) {
          if (last) f1[last] = c;
          continue;
        }
        const m = h.match(/MVGR[\s_-]*([12])/);
        if (m) {
          last = m[1] === '1' ? 1 : 2;
          c1[last] = c;
        }
      }
      if (c1[1] && c1[2]) {
        headerRow = r;
        Object.assign(code, c1);
        Object.assign(full, f1);
      }
    }
    if (!headerRow) {
      res.status(400).json({ success: false, error: `Header row not found. Expected columns: ${MVGR_MAPPING_HEADERS.join(', ')}.` });
      return;
    }

    const byMvgr2 = new Map<string, { mvgr1: string; mvgr1Full: string | null; mvgr2: string; mvgr2Full: string | null }>();
    let skipped = 0;
    let duplicates = 0;
    for (let r = headerRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const mvgr1 = cellStr(row, code[1]).toUpperCase();
      const mvgr2 = cellStr(row, code[2]).toUpperCase();
      if (!mvgr1 && !mvgr2) continue;
      if (!mvgr1 || !mvgr2) {
        skipped++;
        continue;
      }
      if (byMvgr2.has(mvgr2)) duplicates++;
      byMvgr2.set(mvgr2, {
        mvgr1,
        mvgr1Full: (full[1] ? cellStr(row, full[1]).toUpperCase() : '') || null,
        mvgr2,
        mvgr2Full: (full[2] ? cellStr(row, full[2]).toUpperCase() : '') || null,
      });
    }
    const rows = [...byMvgr2.values()];
    if (rows.length === 0) {
      res.status(400).json({ success: false, error: 'No valid rows found (each row needs MVGR-1 and MVGR-2).' });
      return;
    }

    await prisma.$transaction([
      prisma.$executeRaw`TRUNCATE TABLE m_fabric_main_mvgr_mapping RESTART IDENTITY`,
      prisma.$executeRaw`
        INSERT INTO m_fabric_main_mvgr_mapping (mvgr1, mvgr1_full_form, mvgr2, mvgr2_full_form)
        VALUES ${Prisma.join(rows.map((r) => Prisma.sql`(${r.mvgr1}, ${r.mvgr1Full}, ${r.mvgr2}, ${r.mvgr2Full})`))}
      `,
    ]);
    console.log(`[FabricMainMvgrMapping] Replaced table with ${rows.length} rows (${skipped} skipped, ${duplicates} duplicate MVGR-2)`);

    const notes = [
      skipped > 0 ? `${skipped} rows skipped (missing MVGR-1 or MVGR-2)` : '',
      duplicates > 0 ? `${duplicates} duplicate MVGR-2 (last kept)` : '',
    ].filter(Boolean).join(', ');
    res.json({
      success: true,
      message: `MVGR mapping updated: ${rows.length} rows inserted${notes ? `; ${notes}` : ''}.`,
      data: {
        total: rows.length,
        mvgr1Count: new Set(rows.map((r) => r.mvgr1)).size,
        skipped: skipped + duplicates,
        lastUpdated: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    console.error('[FabricMainMvgrMapping] Upload error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ── Bulk add (copy a whole major category, 2026-11-23) ──────────────────────

/** Whole-row signature over `keys`, for duplicate checks. */
export function expenseRowSignature(row: Record<string, any>, keys: string[]): string {
  return keys.map((k) => String(row[k] ?? '').trim().toUpperCase()).join('\u0001');
}

/**
 * Of `rows` (raw + prisma tables), which already exist in the table with exactly
 * the same values on `keys`? Looks them up by the first key's values, so it
 * is one query however many rows there are. Returns their signatures.
 */
export async function findExistingExpenseRows(
  tableKey: string,
  rows: Record<string, any>[],
  keys: string[],
  client: PrismaOrTx = prisma
): Promise<Set<string>> {
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config || config.kind === 'hierarchy' || rows.length === 0 || keys.length === 0) return new Set();
  const lead = keys[0];
  const leadValues = [...new Set(rows.map((r) => String(r[lead] ?? '')))];
  if (config.kind === 'prisma') {
    const found: Record<string, any>[] = await (client as any)[config.delegateName].findMany({
      where: { [lead]: { in: leadValues } },
      select: Object.fromEntries(keys.map((k) => [k, true])),
    });
    return new Set(found.map((r) => expenseRowSignature(r, keys)));
  }
  const cols = Prisma.join(keys.map((k) => Prisma.raw(`"${k}"`)), ', ');
  const existing = await client.$queryRaw<Record<string, any>[]>(
    Prisma.sql`SELECT ${cols} FROM ${Prisma.raw(`"${config.tableName}"`)} WHERE ${Prisma.raw(`"${lead}"`)}::text = ANY(${leadValues})`
  );
  return new Set(existing.map((r) => expenseRowSignature(r, keys)));
}

/** Inserts many rows into a raw or prisma table with multi-row INSERTs (500 per
 * statement). Returns how many were inserted. */
export async function applyExpenseRowsBulkInsert(
  tableKey: string,
  rows: Record<string, any>[],
  client: PrismaOrTx = prisma
): Promise<number> {
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) throw new Error(`Unknown table key: ${tableKey}`);
  if (!config.allowCreate && !config.allowBulkAdd) throw new Error(`Adding rows is not supported for "${tableKey}".`);
  if (config.kind === 'hierarchy') throw new Error(`Bulk add is not supported for "${tableKey}".`);
  if (rows.length === 0) return 0;
  if (config.kind === 'prisma') {
    let n = 0;
    for (let i = 0; i < rows.length; i += 500) {
      n += (await (client as any)[config.delegateName].createMany({ data: rows.slice(i, i + 500) })).count;
    }
    return n;
  }
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const colTypes = await getRawColumnTypes(client, config.tableName, keys);
  const tableSql = Prisma.raw(`"${config.tableName}"`);
  const colsSql = Prisma.join(keys.map((k) => Prisma.raw(`"${k}"`)), ', ');
  let inserted = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const valuesSql = Prisma.join(
      chunk.map((r) => Prisma.sql`(${Prisma.join(keys.map((k) => (r[k] === undefined ? Prisma.sql`DEFAULT` : castRawValue(r[k], colTypes.get(k)))), ', ')})`),
      ', '
    );
    inserted += await client.$executeRaw(Prisma.sql`INSERT INTO ${tableSql} (${colsSql}) VALUES ${valuesSql}`);
  }
  // New mandatory-grid rows change which fields the article pages show.
  if (tableKey === 'mandatory-grid') {
    invalidateMandatoryGridCache();
    invalidateFieldVisibilityCache();
  }
  return inserted;
}

/** GET /expense/table/:tableKey/rows-by?column=&value= — every row whose
 * `column` equals `value` (editable columns only, max 5000), e.g. all
 * attribute/value rows of one major category, to copy into a bulk add. */
export async function getExpenseRowsByColumn(req: Request, res: Response) {
  const { tableKey } = req.params;
  const { column, value, includeId } = req.query as Record<string, string | undefined>;
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) return res.status(404).json({ success: false, error: `Unknown table key: ${tableKey}` });
  if (config.kind === 'hierarchy') return res.status(400).json({ success: false, error: 'Not supported for this table.' });
  // includeId=1 adds the row id (for "Delete major category"); the copy
  // flow leaves it out because ids can't be sent on new rows.
  const editable = [
    ...(includeId === '1' ? [config.idColumn] : []),
    ...config.columns.filter((c) => c.editable !== false).map((c) => c.key),
  ];
  if (!column || !config.columns.some((c) => c.key === column) || value === undefined) {
    return res.status(400).json({ success: false, error: 'column and value are required.' });
  }
  try {
    if (config.kind === 'prisma') {
      const rows = await withPrismaRetry(() =>
        (prisma as any)[config.delegateName].findMany({
          where: { [column]: value },
          select: Object.fromEntries(editable.map((k) => [k, true])),
          orderBy: { [config.idColumn]: 'asc' },
          take: 5000,
        })
      );
      return res.json({ success: true, data: serializeBigInts(rows), columns: editable });
    }
    const cols = Prisma.join(editable.map((k) => Prisma.raw(`"${k}"`)), ', ');
    const rows = await withPrismaRetry(() =>
      prisma.$queryRaw<Record<string, any>[]>(
        Prisma.sql`SELECT ${cols} FROM ${Prisma.raw(`"${config.tableName}"`)} WHERE ${Prisma.raw(`"${column}"`)}::text = ${value} ORDER BY ${cols} LIMIT 5000`
      )
    );
    return res.json({ success: true, data: serializeBigInts(rows), columns: editable });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
}


// ── Bulk delete (one request for many rows, 2026-11-24) ─────────────────────

/** Current rows (all columns) for these ids. Raw + prisma tables only. */
export async function fetchExpenseRowsByIds(tableKey: string, ids: string[]): Promise<Record<string, any>[]> {
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config || ids.length === 0) return [];
  if (config.kind === 'prisma') {
    const delegate = (prisma as any)[config.delegateName];
    const rows = await delegate.findMany({ where: { [config.idColumn]: { in: ids.map((id) => coercePrismaId(config, id)) } } });
    return serializeBigInts(rows);
  }
  if (config.kind === 'raw') {
    const nums = ids.map((id) => Number(id)).filter((n) => Number.isFinite(n));
    const rows = await prisma.$queryRaw<any[]>(
      Prisma.sql`SELECT * FROM ${Prisma.raw(`"${config.tableName}"`)} WHERE ${Prisma.raw(`"${config.idColumn}"`)} = ANY(${nums})`
    );
    return serializeBigInts(rows);
  }
  return [];
}

/** Deletes these ids in one statement; returns how many went. */
export async function applyExpenseRowsBulkDelete(tableKey: string, ids: string[], client: PrismaOrTx = prisma): Promise<number> {
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) throw new Error(`Unknown table key: ${tableKey}`);
  if (!config.allowDelete && !config.allowBulkDelete) throw new Error(`Deleting rows is not supported for "${tableKey}".`);
  if (ids.length === 0) return 0;
  if (config.kind === 'prisma') {
    const delegate = (client as any)[config.delegateName];
    const r = await delegate.deleteMany({ where: { [config.idColumn]: { in: ids.map((id) => coercePrismaId(config, id)) } } });
    return r.count;
  }
  if (config.kind === 'raw') {
    const nums = ids.map((id) => Number(id)).filter((n) => Number.isFinite(n));
    const n = await client.$executeRaw(
      Prisma.sql`DELETE FROM ${Prisma.raw(`"${config.tableName}"`)} WHERE ${Prisma.raw(`"${config.idColumn}"`)} = ANY(${nums})`
    );
    if (tableKey === 'mandatory-grid') {
      invalidateMandatoryGridCache();
      invalidateFieldVisibilityCache();
    }
    return n;
  }
  throw new Error('Deleting rows is not supported for the hierarchy view.');
}

/** Row ids (as strings) held by PENDING bulk-delete and bulk-edit requests on a table. */
export async function idsInPendingBulkRequests(tableKey: string): Promise<Map<string, { requestId: string; operation: 'UPDATE' | 'DELETE' }>> {
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  const reqs = await withPrismaRetry(() =>
    prisma.expenseChangeRequest.findMany({ where: { tableKey, status: 'PENDING', requestKind: { in: ['BULK_DELETE', 'BULK_EDIT'] } }, select: { id: true, changes: true, requestKind: true } })
  );
  const out = new Map<string, { requestId: string; operation: 'UPDATE' | 'DELETE' }>();
  const idCol = config?.idColumn ?? 'id';
  for (const r of reqs) {
    const rows = ((r.changes as any)?.__bulkRows?.new ?? []) as Record<string, any>[];
    for (const row of rows) if (row[idCol] != null) out.set(String(row[idCol]), { requestId: r.id, operation: r.requestKind === 'BULK_EDIT' ? 'UPDATE' : 'DELETE' });
  }
  return out;
}
