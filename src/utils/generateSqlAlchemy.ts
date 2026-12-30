import type { Edge, Node } from '@xyflow/react'
import type { Field } from '../types'

type TableNodeData = {
  name?: string
  fields?: Field[]
  junctionTable?: boolean
}

type RelationType = 'one-to-one' | 'one-to-many' | 'many-to-many'

type RelationEdgeData = {
  relationType?: RelationType
}

type TypeInfo = {
  pythonType: string
  sqlAlchemyType: string
  imports: string[]
  usesDatetime: boolean
  usesAny: boolean
  usesEnum: boolean
  defaultExpression?: string
}

type EnumDefinition = {
  name: string
  className: string
  members: { name: string; value: string }[]
  firstMember?: string
}

type ColumnModel = {
  fieldName: string
  attributeName: string
  columnName: string
  typeInfo: TypeInfo
  usesUuid: boolean
  defaultExpression?: string
  serverDefault?: string
  onupdate?: string
  nullable: boolean
  primaryKey: boolean
  autoincrement: boolean
  unique: boolean
  index: boolean
  fkFlag: boolean
  foreignKey?: { tableName: string; columnName: string }
}

type RelationshipModel = {
  attributeName: string
  targetClassName: string
  collection: boolean
  optional: boolean
  backPopulates: string
  secondary?: string
  uselistFalse: boolean
}

type Model = {
  nodeId: string
  rawName: string
  tableName: string
  className: string
  columns: ColumnModel[]
  relationships: RelationshipModel[]
  usedAttributeNames: Set<string>
  compositeUniques: string[][]
  junctionTable: boolean
}

type AssociationColumn = {
  name: string
  typeInfo: TypeInfo
  foreignKey: { tableName: string; columnName: string }
}

type AssociationModel = {
  variableName: string
  tableName: string
  columns: AssociationColumn[]
}

const PYTHON_KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
])

const RESERVED_MODEL_ATTRIBUTES = new Set(['metadata', 'registry'])

const RESERVED_GLOBAL_NAMES = new Set([
  'Base',
  'DeclarativeBase',
  'Mapped',
  'mapped_column',
  'relationship',
  'Optional',
  'Any',
  'datetime',
  'uuid',
  'enum',
  'func',
  'JSON',
  'Boolean',
  'Column',
  'DateTime',
  'SAEnum',
  'Enum',
  'Float',
  'ForeignKey',
  'Index',
  'Integer',
  'LargeBinary',
  'String',
  'Table',
  'UniqueConstraint',
  '_enum_values',
])

function getNodeData(node: Node): TableNodeData {
  return (node.data ?? {}) as unknown as TableNodeData
}

function getRelationType(edge: Edge): RelationType {
  return (edge.data as unknown as RelationEdgeData | undefined)?.relationType ?? 'one-to-many'
}

function capitalize(value: string) {
  if (!value) return value
  return value[0].toUpperCase() + value.slice(1)
}

function pluralizeRelationName(name: string) {
  if (name.endsWith('s')) return name
  if (/[aeiou]y$/i.test(name)) return `${name}s`
  if (name.endsWith('y')) return `${name.slice(0, -1)}ies`
  return `${name}s`
}

function pyString(value: string) {
  return JSON.stringify(value)
}

function toSnakeCase(value: string) {
  return value
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
}

function toPascalCase(value: string, fallback: string) {
  const words = toSnakeCase(value).split('_').filter(Boolean)
  let result = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('')
  if (!result) result = fallback
  if (/^[0-9]/.test(result)) result = `${fallback}${result}`
  return result
}

function allocateClassName(base: string, usedNames: Set<string>, suffix: string) {
  let candidate = base
  if (usedNames.has(candidate) || RESERVED_GLOBAL_NAMES.has(candidate)) {
    candidate = `${base}${suffix}`
  }
  let counter = 2
  while (usedNames.has(candidate) || RESERVED_GLOBAL_NAMES.has(candidate)) {
    candidate = `${base}${suffix}${counter}`
    counter += 1
  }
  usedNames.add(candidate)
  return candidate
}

function allocateAttributeName(model: Model, rawName: string) {
  let base = toSnakeCase(rawName)
  if (!base) base = 'field'
  if (/^[0-9]/.test(base)) base = `field_${base}`
  if (PYTHON_KEYWORDS.has(base) || RESERVED_MODEL_ATTRIBUTES.has(base)) base = `${base}_`

  let candidate = base
  let counter = 2
  while (model.usedAttributeNames.has(candidate)) {
    candidate = `${base}_${counter}`
    counter += 1
  }
  model.usedAttributeNames.add(candidate)
  return candidate
}

function allocateRelationshipName(model: Model, rawName: string) {
  let base = toSnakeCase(rawName)
  if (!base) base = 'relation'
  if (/^[0-9]/.test(base)) base = `relation_${base}`

  let candidate = base
  if (
    PYTHON_KEYWORDS.has(candidate)
    || RESERVED_MODEL_ATTRIBUTES.has(candidate)
    || model.usedAttributeNames.has(candidate)
  ) {
    candidate = `${base}_relation`
    let counter = 2
    while (
      PYTHON_KEYWORDS.has(candidate)
      || RESERVED_MODEL_ATTRIBUTES.has(candidate)
      || model.usedAttributeNames.has(candidate)
    ) {
      candidate = `${base}_relation_${counter}`
      counter += 1
    }
  }
  model.usedAttributeNames.add(candidate)
  return candidate
}

function buildTypeInfo(
  type: string,
  enumsByName: Map<string, EnumDefinition>,
  includeDefaults = true,
): TypeInfo {
  switch (type) {
    case 'String':
      return {
        pythonType: 'str',
        sqlAlchemyType: 'String',
        imports: ['String'],
        usesDatetime: false,
        usesAny: false,
        usesEnum: false,
      }
    case 'Int':
      return {
        pythonType: 'int',
        sqlAlchemyType: 'Integer',
        imports: ['Integer'],
        usesDatetime: false,
        usesAny: false,
        usesEnum: false,
      }
    case 'Int_autoinc':
      return {
        pythonType: 'int',
        sqlAlchemyType: 'Integer',
        imports: ['Integer'],
        usesDatetime: false,
        usesAny: false,
        usesEnum: false,
      }
    case 'String_uuid':
    case 'String_cuid':
      return {
        pythonType: 'str',
        sqlAlchemyType: 'String(36)',
        imports: ['String'],
        usesDatetime: false,
        usesAny: false,
        usesEnum: false,
      }
    case 'Float':
      return {
        pythonType: 'float',
        sqlAlchemyType: 'Float',
        imports: ['Float'],
        usesDatetime: false,
        usesAny: false,
        usesEnum: false,
      }
    case 'Boolean':
      return {
        pythonType: 'bool',
        sqlAlchemyType: 'Boolean',
        imports: ['Boolean'],
        usesDatetime: false,
        usesAny: false,
        usesEnum: false,
      }
    case 'DateTime':
      return {
        pythonType: 'datetime',
        sqlAlchemyType: 'DateTime',
        imports: ['DateTime'],
        usesDatetime: true,
        usesAny: false,
        usesEnum: false,
      }
    case 'Json':
      return {
        pythonType: 'dict[str, Any]',
        sqlAlchemyType: 'JSON',
        imports: ['JSON'],
        usesDatetime: false,
        usesAny: true,
        usesEnum: false,
      }
    case 'Bytes':
      return {
        pythonType: 'bytes',
        sqlAlchemyType: 'LargeBinary',
        imports: ['LargeBinary'],
        usesDatetime: false,
        usesAny: false,
        usesEnum: false,
      }
    default: {
      const enumDefinition = enumsByName.get(type)
      if (enumDefinition) {
        return {
          pythonType: enumDefinition.className,
          sqlAlchemyType: `SAEnum(${enumDefinition.className}, name=${pyString(enumDefinition.name)}, values_callable=_enum_values)`,
          imports: ['Enum as SAEnum'],
          usesDatetime: false,
          usesAny: false,
          usesEnum: true,
          defaultExpression:
            includeDefaults && enumDefinition.firstMember
              ? `${enumDefinition.className}.${enumDefinition.firstMember}`
              : undefined,
        }
      }
      return {
        pythonType: 'str',
        sqlAlchemyType: 'String',
        imports: ['String'],
        usesDatetime: false,
        usesAny: false,
        usesEnum: false,
      }
    }
  }
}

function getTimestampKind(field: Field): 'created' | 'updated' | null {
  if (field.type !== 'DateTime' || field.pk) return null
  const normalized = String(field.name).toLowerCase().replace(/[_\s-]+/g, ' ')
  if (/created\s*at|createdat|created_at/.test(normalized)) return 'created'
  if (/updated\s*at|updatedat|updated_at/.test(normalized)) return 'updated'
  return null
}

function buildEnumDefinitions(
  enums: { name: string; values: string[] }[],
  referencedEnumNames: Set<string>,
  usedGlobalNames: Set<string>,
) {
  const enumDefinitions: EnumDefinition[] = []
  const enumsByName = new Map<string, EnumDefinition>()
  const seenNames = new Set<string>()

  for (const enumInput of enums) {
    if (!referencedEnumNames.has(enumInput.name) || seenNames.has(enumInput.name)) continue
    seenNames.add(enumInput.name)

    const className = allocateClassName(
      toPascalCase(enumInput.name, 'Enum'),
      usedGlobalNames,
      'Enum',
    )
    const usedMemberNames = new Set<string>()
    const members = (enumInput.values ?? []).map((value) => {
      let base = toSnakeCase(String(value)).toUpperCase()
      if (!base) base = 'VALUE'
      if (/^[0-9]/.test(base)) base = `VALUE_${base}`
      if (PYTHON_KEYWORDS.has(base)) base = `${base}_`

      let memberName = base
      let counter = 2
      while (usedMemberNames.has(memberName)) {
        memberName = `${base}_${counter}`
        counter += 1
      }
      usedMemberNames.add(memberName)
      return { name: memberName, value: String(value) }
    })

    const definition: EnumDefinition = {
      name: enumInput.name,
      className,
      members,
      firstMember: members[0]?.name,
    }
    enumDefinitions.push(definition)
    enumsByName.set(enumInput.name, definition)
  }

  return { enumDefinitions, enumsByName }
}

function findColumnByName(model: Model, name: string) {
  const normalized = name.toLowerCase()
  return model.columns.find((column) => column.columnName.toLowerCase() === normalized)
    ?? model.columns.find((column) => column.attributeName.toLowerCase() === normalized)
}

function getSourcePrimaryKey(model: Model, nodeData: TableNodeData) {
  const fields = nodeData.fields ?? []
  const pkField = fields.find((field) => field.pk)
  const fieldName = String(pkField?.name ?? 'id')
  const pkColumn = model.columns.find((column) => column.primaryKey)
    ?? findColumnByName(model, fieldName)
  return {
    fieldName,
    fieldType: pkField?.type ?? 'Int',
    columnName: pkColumn?.columnName ?? fieldName,
  }
}

function createGeneratedForeignKeyColumn(
  targetModel: Model,
  rawName: string,
  sourcePkType: string,
  enumsByName: Map<string, EnumDefinition>,
  options: { index: boolean; unique: boolean },
): ColumnModel {
  return {
    fieldName: rawName,
    attributeName: allocateAttributeName(targetModel, rawName),
    columnName: rawName,
    typeInfo: buildTypeInfo(sourcePkType, enumsByName, false),
    usesUuid: false,
    nullable: false,
    primaryKey: false,
    autoincrement: false,
    unique: options.unique,
    index: options.index,
    fkFlag: false,
  }
}

function applyForeignKey(
  column: ColumnModel,
  sourceModel: Model,
  sourcePkColumnName: string,
  sourcePkType: string,
  enumsByName: Map<string, EnumDefinition>,
) {
  column.typeInfo = buildTypeInfo(sourcePkType, enumsByName, false)
  column.usesUuid = false
  column.defaultExpression = undefined
  column.foreignKey = {
    tableName: sourceModel.tableName,
    columnName: sourcePkColumnName,
  }
}

function addManyToManyAssociation(
  sourceModel: Model,
  targetModel: Model,
  sourcePk: { fieldType: string; columnName: string },
  targetPk: { fieldType: string; columnName: string },
  enumsByName: Map<string, EnumDefinition>,
  usedTableNames: Set<string>,
  usedGlobalNames: Set<string>,
): AssociationModel {
  const baseTableName = `${sourceModel.tableName}${targetModel.className}`
  let tableName = baseTableName
  let tableCounter = 2
  while (usedTableNames.has(tableName.toLowerCase())) {
    tableName = `${baseTableName}${tableCounter}`
    tableCounter += 1
  }
  usedTableNames.add(tableName.toLowerCase())

  let baseVariableName = toSnakeCase(tableName) || 'association'
  if (/^[0-9]/.test(baseVariableName)) baseVariableName = `association_${baseVariableName}`
  if (PYTHON_KEYWORDS.has(baseVariableName) || RESERVED_GLOBAL_NAMES.has(baseVariableName)) {
    baseVariableName = `${baseVariableName}_association`
  }
  let variableName = baseVariableName
  let variableCounter = 2
  while (usedGlobalNames.has(variableName)) {
    variableName = `${baseVariableName}_${variableCounter}`
    variableCounter += 1
  }
  usedGlobalNames.add(variableName)

  const usedColumnNames = new Set<string>()
  const createColumn = (
    rawName: string,
    fieldType: string,
    sourceModelForColumn: Model,
    sourceColumnName: string,
  ): AssociationColumn => {
    let columnName = rawName
    let columnCounter = 2
    while (usedColumnNames.has(columnName.toLowerCase())) {
      columnName = `${rawName}_${columnCounter}`
      columnCounter += 1
    }
    usedColumnNames.add(columnName.toLowerCase())
    return {
      name: columnName,
      typeInfo: buildTypeInfo(fieldType, enumsByName, false),
      foreignKey: {
        tableName: sourceModelForColumn.tableName,
        columnName: sourceColumnName,
      },
    }
  }

  return {
    variableName,
    tableName,
    columns: [
      createColumn(
        `${sourceModel.rawName}_id`,
        sourcePk.fieldType,
        sourceModel,
        sourcePk.columnName,
      ),
      createColumn(
        `${targetModel.rawName}_id`,
        targetPk.fieldType,
        targetModel,
        targetPk.columnName,
      ),
    ],
  }
}

function formatForeignKey(tableName: string, columnName: string) {
  const simpleIdentifier = /^[A-Za-z_][A-Za-z0-9_]*$/
  const formatPart = (value: string) => (
    simpleIdentifier.test(value) ? value : `"${value.replace(/"/g, '""')}"`
  )
  return `${formatPart(tableName)}.${formatPart(columnName)}`
}

export function generateSqlAlchemyModels(
  nodes: Node[],
  edges: Edge[],
  enums: { name: string; values: string[] }[] = [],
): string {
  const nodeById = Object.fromEntries(nodes.map((node) => [node.id, node]))
  const flags = { usesAny: false, usesDatetime: false, usesEnum: false, usesOptional: false, usesUuid: false }
  const sqlImports = new Set<string>()

  const inputEnumNames = new Set((enums || []).map((enumInput) => enumInput.name))
  const referencedEnumNames = new Set<string>()
  for (const node of nodes) {
    for (const field of getNodeData(node).fields ?? []) {
      if (inputEnumNames.has(field.type)) referencedEnumNames.add(field.type)
    }
  }

  const usedGlobalNames = new Set<string>()
  const { enumDefinitions, enumsByName } = buildEnumDefinitions(
    enums || [],
    referencedEnumNames,
    usedGlobalNames,
  )

  const models: Model[] = []
  const modelByNodeId = new Map<string, Model>()
  const usedTableNames = new Set<string>()

  for (const node of nodes) {
    const nodeData = getNodeData(node)
    const rawName = String(nodeData.name ?? node.id)
    const tableName = capitalize(rawName)
    const className = allocateClassName(toPascalCase(rawName, 'Model'), usedGlobalNames, 'Model')
    usedTableNames.add(tableName.toLowerCase())

    const model: Model = {
      nodeId: node.id,
      rawName,
      tableName,
      className,
      columns: [],
      relationships: [],
      usedAttributeNames: new Set<string>(RESERVED_MODEL_ATTRIBUTES),
      compositeUniques: [],
      junctionTable: nodeData.junctionTable === true,
    }

    for (const field of nodeData.fields ?? []) {
      const timestampKind = getTimestampKind(field)
      let attributeName: string
      let columnName: string

      if (timestampKind) {
        const canonicalAttribute = timestampKind === 'created' ? 'created_at' : 'updated_at'
        const canonicalColumn = timestampKind === 'created' ? 'createdAt' : 'updatedAt'
        if (!model.usedAttributeNames.has(canonicalAttribute)) {
          attributeName = canonicalAttribute
          columnName = canonicalColumn
          model.usedAttributeNames.add(attributeName)
        } else {
          attributeName = allocateAttributeName(model, String(field.name))
          columnName = String(field.name)
        }
      } else {
        columnName = String(field.name)
        attributeName = allocateAttributeName(model, columnName)
      }

      const typeInfo = buildTypeInfo(field.type, enumsByName)
      const primaryKey = field.pk === true
      const nullable = primaryKey ? false : timestampKind ? false : field.nullable === true
      const unique = !primaryKey && field.unique === true
      const index = !primaryKey && !unique && field.index === true
      const usesUuid = primaryKey && field.type === 'String_uuid'
      const defaultExpression = usesUuid
        ? 'lambda: str(uuid.uuid4())'
        : typeInfo.defaultExpression

      model.columns.push({
        fieldName: String(field.name),
        attributeName,
        columnName,
        typeInfo,
        usesUuid,
        defaultExpression,
        serverDefault: timestampKind ? 'func.now()' : undefined,
        onupdate: timestampKind === 'updated' ? 'func.now()' : undefined,
        nullable,
        primaryKey,
        autoincrement: primaryKey && field.type === 'Int_autoinc',
        unique,
        index,
        fkFlag: field.fk === true,
      })
    }

    models.push(model)
    modelByNodeId.set(node.id, model)
  }

  const associations: AssociationModel[] = []

  for (const edge of edges) {
    const sourceNode = nodeById[edge.source]
    const targetNode = nodeById[edge.target]
    if (!sourceNode || !targetNode) continue

    const sourceModel = modelByNodeId.get(edge.source)
    const targetModel = modelByNodeId.get(edge.target)
    if (!sourceModel || !targetModel) continue

    const sourceNodeData = getNodeData(sourceNode)
    const relationType = getRelationType(edge)
    const sourcePk = getSourcePrimaryKey(sourceModel, sourceNodeData)

    if (relationType === 'one-to-many') {
      let foreignKeyColumn: ColumnModel | undefined

      if (targetModel.junctionTable) {
        const junctionForeignKeyColumns = targetModel.columns.filter((column) => column.fkFlag)
        const foreignKeyName = junctionForeignKeyColumns.some(
          (column) => column.columnName === sourcePk.fieldName,
        )
          ? sourcePk.fieldName
          : `${sourceModel.rawName}_id`
        foreignKeyColumn = findColumnByName(targetModel, foreignKeyName)
        if (!foreignKeyColumn) {
          foreignKeyColumn = createGeneratedForeignKeyColumn(
            targetModel,
            foreignKeyName,
            sourcePk.fieldType,
            enumsByName,
            { index: false, unique: false },
          )
          targetModel.columns.push(foreignKeyColumn)
        }
      } else {
        const foreignKeyName = `${sourceModel.rawName}_id`
        foreignKeyColumn = findColumnByName(targetModel, foreignKeyName)
        if (!foreignKeyColumn) {
          foreignKeyColumn = createGeneratedForeignKeyColumn(
            targetModel,
            foreignKeyName,
            sourcePk.fieldType,
            enumsByName,
            { index: true, unique: false },
          )
          targetModel.columns.push(foreignKeyColumn)
        }
      }

      applyForeignKey(
        foreignKeyColumn,
        sourceModel,
        sourcePk.columnName,
        sourcePk.fieldType,
        enumsByName,
      )

      const targetRelationName = allocateRelationshipName(targetModel, sourceModel.rawName)
      const inverseRelationName = allocateRelationshipName(
        sourceModel,
        pluralizeRelationName(targetModel.rawName),
      )
      targetModel.relationships.push({
        attributeName: targetRelationName,
        targetClassName: sourceModel.className,
        collection: false,
        optional: foreignKeyColumn.nullable,
        backPopulates: inverseRelationName,
        uselistFalse: false,
      })
      sourceModel.relationships.push({
        attributeName: inverseRelationName,
        targetClassName: targetModel.className,
        collection: true,
        optional: false,
        backPopulates: targetRelationName,
        uselistFalse: false,
      })
    } else if (relationType === 'one-to-one') {
      const foreignKeyName = `${sourceModel.rawName}_id`
      let foreignKeyColumn = findColumnByName(targetModel, foreignKeyName)
      if (!foreignKeyColumn) {
        foreignKeyColumn = createGeneratedForeignKeyColumn(
          targetModel,
          foreignKeyName,
          sourcePk.fieldType,
          enumsByName,
          { index: false, unique: true },
        )
        targetModel.columns.push(foreignKeyColumn)
      }
      applyForeignKey(
        foreignKeyColumn,
        sourceModel,
        sourcePk.columnName,
        sourcePk.fieldType,
        enumsByName,
      )
      if (!foreignKeyColumn.primaryKey) {
        foreignKeyColumn.unique = true
        foreignKeyColumn.index = false
      }

      const targetRelationName = allocateRelationshipName(targetModel, sourceModel.rawName)
      const sourceRelationName = allocateRelationshipName(sourceModel, targetModel.rawName)
      targetModel.relationships.push({
        attributeName: targetRelationName,
        targetClassName: sourceModel.className,
        collection: false,
        optional: foreignKeyColumn.nullable,
        backPopulates: sourceRelationName,
        uselistFalse: true,
      })
      sourceModel.relationships.push({
        attributeName: sourceRelationName,
        targetClassName: targetModel.className,
        collection: false,
        optional: true,
        backPopulates: targetRelationName,
        uselistFalse: true,
      })
    } else if (relationType === 'many-to-many') {
      const targetPk = getSourcePrimaryKey(targetModel, getNodeData(targetNode))
      const association = addManyToManyAssociation(
        sourceModel,
        targetModel,
        sourcePk,
        targetPk,
        enumsByName,
        usedTableNames,
        usedGlobalNames,
      )
      associations.push(association)

      const sourceRelationName = allocateRelationshipName(
        sourceModel,
        pluralizeRelationName(targetModel.rawName),
      )
      const targetRelationName = allocateRelationshipName(
        targetModel,
        pluralizeRelationName(sourceModel.rawName),
      )
      sourceModel.relationships.push({
        attributeName: sourceRelationName,
        targetClassName: targetModel.className,
        collection: true,
        optional: false,
        backPopulates: targetRelationName,
        secondary: association.variableName,
        uselistFalse: false,
      })
      targetModel.relationships.push({
        attributeName: targetRelationName,
        targetClassName: sourceModel.className,
        collection: true,
        optional: false,
        backPopulates: sourceRelationName,
        secondary: association.variableName,
        uselistFalse: false,
      })
    }
  }

  for (const model of models) {
    if (!model.junctionTable) continue
    const foreignKeyColumns = model.columns.filter((column) => column.fkFlag)
    if (foreignKeyColumns.length !== 2) continue

    const uniqueColumns = foreignKeyColumns.map((column) => column.columnName)
    if (!model.compositeUniques.some((existing) => (
      existing.length === uniqueColumns.length
      && existing.every((columnName, index) => columnName === uniqueColumns[index])
    ))) {
      model.compositeUniques.push(uniqueColumns)
    }
    for (const column of foreignKeyColumns) {
      if (!column.primaryKey && !column.unique) column.index = true
    }
  }

  for (const model of models) {
    for (const column of model.columns) {
      for (const sqlImport of column.typeInfo.imports) sqlImports.add(sqlImport)
      if (column.typeInfo.usesDatetime) flags.usesDatetime = true
      if (column.typeInfo.usesAny) flags.usesAny = true
      if (column.typeInfo.usesEnum) flags.usesEnum = true
      if (column.usesUuid) flags.usesUuid = true
      if (column.nullable) flags.usesOptional = true
      if (column.foreignKey) sqlImports.add('ForeignKey')
      if (column.serverDefault || column.onupdate) sqlImports.add('func')
    }
    if (model.compositeUniques.length > 0) sqlImports.add('UniqueConstraint')
    for (const relationship of model.relationships) {
      if (relationship.optional) flags.usesOptional = true
    }
  }

  for (const association of associations) {
    sqlImports.add('Column')
    sqlImports.add('ForeignKey')
    sqlImports.add('Table')
    for (const column of association.columns) {
      for (const sqlImport of column.typeInfo.imports) sqlImports.add(sqlImport)
      if (column.typeInfo.usesDatetime) flags.usesDatetime = true
      if (column.typeInfo.usesAny) flags.usesAny = true
      if (column.typeInfo.usesEnum) flags.usesEnum = true
    }
  }

  if (enumDefinitions.length > 0) {
    flags.usesEnum = true
    sqlImports.add('Enum as SAEnum')
  }

  const hasModels = models.length > 0
  const hasColumns = models.some((model) => model.columns.length > 0)
  const hasRelationships = models.some((model) => model.relationships.length > 0)

  const importLines: string[] = ['from __future__ import annotations', '']
  if (flags.usesEnum) importLines.push('import enum')
  if (flags.usesUuid) importLines.push('import uuid')
  if (flags.usesDatetime) importLines.push('from datetime import datetime')
  const typingImports = [
    ...(flags.usesAny ? ['Any'] : []),
    ...(flags.usesOptional ? ['Optional'] : []),
  ]
  if (typingImports.length > 0) importLines.push(`from typing import ${typingImports.join(', ')}`)

  if (importLines.length > 2) importLines.push('')
  if (sqlImports.size > 0) {
    importLines.push('from sqlalchemy import (')
    for (const sqlImport of [...sqlImports].sort()) {
      importLines.push(`    ${sqlImport},`)
    }
    importLines.push(')')
  }

  const ormImports = ['DeclarativeBase']
  if (hasModels && (hasColumns || hasRelationships)) ormImports.push('Mapped')
  if (hasColumns) ormImports.push('mapped_column')
  if (hasRelationships) ormImports.push('relationship')
  importLines.push(`from sqlalchemy.orm import ${ormImports.join(', ')}`)

  const blocks: string[] = ['class Base(DeclarativeBase):\n    pass']

  if (enumDefinitions.length > 0) {
    blocks.push(
      'def _enum_values(enum_cls: type[enum.Enum]) -> list[str]:\n'
      + '    return [member.value for member in enum_cls]',
    )
    for (const enumDefinition of enumDefinitions) {
      const memberLines = enumDefinition.members.length > 0
        ? enumDefinition.members.map((member) => `    ${member.name} = ${pyString(member.value)}`)
        : ['    pass']
      blocks.push(
        `class ${enumDefinition.className}(str, enum.Enum):\n${memberLines.join('\n')}`,
      )
    }
  }

  for (const association of associations) {
    const columnLines = association.columns.map((column) => (
      `    Column(${pyString(column.name)}, ${column.typeInfo.sqlAlchemyType}, `
      + `ForeignKey(${pyString(formatForeignKey(column.foreignKey.tableName, column.foreignKey.columnName))}), `
      + 'primary_key=True),'
    ))
    blocks.push(
      `${association.variableName} = Table(\n`
      + `    ${pyString(association.tableName)},\n`
      + '    Base.metadata,\n'
      + `${columnLines.join('\n')}\n`
      + ')',
    )
  }

  for (const model of models) {
    const lines = [
      `class ${model.className}(Base):`,
      `    __tablename__ = ${pyString(model.tableName)}`,
    ]

    if (model.compositeUniques.length === 1) {
      const constraint = model.compositeUniques[0].map(pyString).join(', ')
      lines.push(`    __table_args__ = (UniqueConstraint(${constraint}),)`)
    } else if (model.compositeUniques.length > 1) {
      lines.push('    __table_args__ = (')
      for (const uniqueColumns of model.compositeUniques) {
        lines.push(`        UniqueConstraint(${uniqueColumns.map(pyString).join(', ')}),`)
      }
      lines.push('    )')
    }

    if (model.columns.length > 0) {
      lines.push('')
      for (const column of model.columns) {
        const annotation = column.nullable
          ? `Optional[${column.typeInfo.pythonType}]`
          : column.typeInfo.pythonType
        const args: string[] = []
        if (column.columnName !== column.attributeName) args.push(pyString(column.columnName))
        args.push(column.typeInfo.sqlAlchemyType)
        if (column.foreignKey) {
          args.push(
            `ForeignKey(${pyString(formatForeignKey(column.foreignKey.tableName, column.foreignKey.columnName))})`,
          )
        }
        if (column.primaryKey) args.push('primary_key=True')
        if (column.autoincrement) args.push('autoincrement=True')
        if (column.nullable) args.push('nullable=True')
        if (column.unique && !column.primaryKey) args.push('unique=True')
        if (column.index && !column.primaryKey && !column.unique) args.push('index=True')
        if (column.defaultExpression) args.push(`default=${column.defaultExpression}`)
        if (column.serverDefault) args.push(`server_default=${column.serverDefault}`)
        if (column.onupdate) args.push(`onupdate=${column.onupdate}`)
        lines.push(
          `    ${column.attributeName}: Mapped[${annotation}] = mapped_column(${args.join(', ')})`,
        )
      }
    }

    if (model.relationships.length > 0) {
      lines.push('')
      for (const relationship of model.relationships) {
        const annotation = relationship.collection
          ? `Mapped[list[${relationship.targetClassName}]]`
          : `Mapped[${relationship.optional ? `Optional[${relationship.targetClassName}]` : relationship.targetClassName}]`
        const args = [`back_populates=${pyString(relationship.backPopulates)}`]
        if (relationship.secondary) args.push(`secondary=${relationship.secondary}`)
        if (relationship.uselistFalse) args.push('uselist=False')
        lines.push(
          `    ${relationship.attributeName}: ${annotation} = relationship(${args.join(', ')})`,
        )
      }
    }

    blocks.push(lines.join('\n'))
  }

  return `${importLines.join('\n')}\n\n\n${blocks.join('\n\n\n')}\n`
}
