/* @license Enterprise */

import {
  DEFAULT_RELATIONS_OBJECTS_STANDARD_IDS,
  STANDARD_OBJECTS,
} from 'twenty-shared/metadata';
import { FieldMetadataType } from 'twenty-shared/types';
import { isDefined } from 'twenty-shared/utils';

import { RelationType } from 'src/engine/metadata-modules/field-metadata/interfaces/relation-type.interface';

import { type MorphOrRelationFieldMetadataType } from 'src/engine/metadata-modules/field-metadata/types/morph-or-relation-field-metadata-type.type';
import { computeMorphOrRelationFieldJoinColumnName } from 'src/engine/metadata-modules/field-metadata/utils/compute-morph-or-relation-field-join-column-name.util';
import { type FlatEntityMaps } from 'src/engine/metadata-modules/flat-entity/types/flat-entity-maps.type';
import { findFlatEntityByIdInFlatEntityMaps } from 'src/engine/metadata-modules/flat-entity/utils/find-flat-entity-by-id-in-flat-entity-maps.util';
import { type OrmFlatFieldMetadata } from 'src/engine/metadata-modules/flat-field-metadata/types/orm-flat-field-metadata.type';
import { isMorphOrRelationFlatFieldMetadata } from 'src/engine/metadata-modules/flat-field-metadata/utils/is-morph-or-relation-flat-field-metadata.util';
import { type FlatObjectMetadata } from 'src/engine/metadata-modules/flat-object-metadata/types/flat-object-metadata.type';
import { type InheritedReadabilityChildrenParent } from 'src/engine/core-modules/record-share/types/inherited-readability-children-parent.type';
import { type InheritedReadabilityColumnParent } from 'src/engine/core-modules/record-share/types/inherited-readability-column-parent.type';
import { type InheritedReadabilityParent } from 'src/engine/core-modules/record-share/types/inherited-readability-parent.type';
import { getRelationFlatFieldMetadatasOfObject } from 'src/engine/twenty-orm/utils/get-relation-flat-field-metadatas-of-object.util';
import { isManyToOneFlatFieldMetadata } from 'src/engine/twenty-orm/utils/is-many-to-one-flat-field-metadata.util';

type RelationFlatFieldMetadata =
  OrmFlatFieldMetadata<MorphOrRelationFieldMetadataType>;

// Some upgraded workspaces still have the pre-2.23 target fields, but the
// inherited access rules refer to their new deterministic identifiers.
const LEGACY_TARGET_FIELD_IDENTIFIERS = {
  timelineActivity: '20202020-c414-45b9-a60a-ac27aa96229f',
  attachment: '20202020-4f4b-4503-a6fc-6b982f3dffb5',
  noteTarget: '20202020-38ca-4aab-92f5-8a605ca2e4c5',
  taskTarget: '20202020-c8a0-4e85-a016-87e2349cfbec',
} as const;

const resolveLegacyTarget = ({
  flatObjectMetadata,
  flatObjectMetadataMaps,
  relationFlatFieldMetadatas,
  declaredIdentifier,
}: {
  flatObjectMetadata: FlatObjectMetadata;
  flatObjectMetadataMaps: FlatEntityMaps<FlatObjectMetadata>;
  relationFlatFieldMetadatas: RelationFlatFieldMetadata[];
  declaredIdentifier: string;
}): RelationFlatFieldMetadata[] => {
  const objectName = DEFAULT_RELATIONS_OBJECTS_STANDARD_IDS.find(
    (name) =>
      STANDARD_OBJECTS[name].universalIdentifier ===
      flatObjectMetadata.universalIdentifier,
  );

  if (!isDefined(objectName)) {
    return [];
  }

  const target =
    objectName === 'attachment'
      ? {
          name: 'targetNote',
          field: STANDARD_OBJECTS.attachment.fields.targetNote,
          object: STANDARD_OBJECTS.note,
        }
      : {
          name: 'targetPerson',
          field: STANDARD_OBJECTS[objectName].fields.targetPerson,
          object: STANDARD_OBJECTS.person,
        };

  if (declaredIdentifier !== target.field.universalIdentifier) {
    return [];
  }

  // Never infer a sharing relationship from a matching field name alone.
  return relationFlatFieldMetadatas.filter(
    (field) =>
      field.universalIdentifier ===
        LEGACY_TARGET_FIELD_IDENTIFIERS[objectName] &&
      field.applicationId === flatObjectMetadata.applicationId &&
      field.name === target.name &&
      field.isActive &&
      field.type === FieldMetadataType.MORPH_RELATION &&
      isManyToOneFlatFieldMetadata(field) &&
      field.morphId ===
        STANDARD_OBJECTS[objectName].morphIds.targetMorphId.morphId &&
      isDefined(field.relationTargetObjectMetadataId) &&
      flatObjectMetadataMaps.universalIdentifierById[
        field.relationTargetObjectMetadataId
      ] === target.object.universalIdentifier,
  );
};

const isOneToMany = (flatFieldMetadata: RelationFlatFieldMetadata): boolean =>
  flatFieldMetadata.settings?.relationType === RelationType.ONE_TO_MANY;

const resolveColumnParents = ({
  relationFlatFieldMetadatas,
  declaredFlatFieldMetadatas,
  flatObjectMetadataMaps,
}: {
  relationFlatFieldMetadatas: RelationFlatFieldMetadata[];
  declaredFlatFieldMetadatas: RelationFlatFieldMetadata[];
  flatObjectMetadataMaps: FlatEntityMaps<FlatObjectMetadata>;
}): InheritedReadabilityColumnParent[] => {
  const declaredManyToOneFlatFieldMetadatas = declaredFlatFieldMetadatas.filter(
    isManyToOneFlatFieldMetadata,
  );

  const declaredMorphIds = new Set(
    declaredManyToOneFlatFieldMetadatas
      .filter(
        (flatFieldMetadata) =>
          flatFieldMetadata.type === FieldMetadataType.MORPH_RELATION,
      )
      .map((flatFieldMetadata) => flatFieldMetadata.morphId)
      .filter(isDefined),
  );

  const morphSiblingFlatFieldMetadatas = relationFlatFieldMetadatas
    .filter(isManyToOneFlatFieldMetadata)
    .filter(
      (flatFieldMetadata) =>
        flatFieldMetadata.type === FieldMetadataType.MORPH_RELATION &&
        isDefined(flatFieldMetadata.morphId) &&
        declaredMorphIds.has(flatFieldMetadata.morphId),
    );

  const parentFlatFieldMetadatas = [
    ...declaredManyToOneFlatFieldMetadatas,
    ...morphSiblingFlatFieldMetadatas,
  ].filter(
    (flatFieldMetadata, index, flatFieldMetadatas) =>
      flatFieldMetadatas.findIndex(
        (candidate) => candidate.id === flatFieldMetadata.id,
      ) === index,
  );

  return parentFlatFieldMetadatas.flatMap((flatFieldMetadata) => {
    const parentFlatObjectMetadata = findFlatEntityByIdInFlatEntityMaps({
      flatEntityMaps: flatObjectMetadataMaps,
      flatEntityId: flatFieldMetadata.relationTargetObjectMetadataId,
    });

    if (!isDefined(parentFlatObjectMetadata)) {
      return [];
    }

    return [
      {
        kind: 'column' as const,
        fieldMetadataId: flatFieldMetadata.id,
        joinColumnName: computeMorphOrRelationFieldJoinColumnName({
          name: flatFieldMetadata.name,
        }),
        parentFlatObjectMetadata,
      },
    ];
  });
};

const resolveChildrenParents = ({
  declaredFlatFieldMetadatas,
  flatFieldMetadataMaps,
  flatObjectMetadataMaps,
}: {
  declaredFlatFieldMetadatas: RelationFlatFieldMetadata[];
  flatFieldMetadataMaps: FlatEntityMaps<OrmFlatFieldMetadata>;
  flatObjectMetadataMaps: FlatEntityMaps<FlatObjectMetadata>;
}): InheritedReadabilityChildrenParent[] =>
  declaredFlatFieldMetadatas
    .filter(isOneToMany)
    .flatMap((flatFieldMetadata) => {
      const childFlatObjectMetadata = findFlatEntityByIdInFlatEntityMaps({
        flatEntityMaps: flatObjectMetadataMaps,
        flatEntityId: flatFieldMetadata.relationTargetObjectMetadataId,
      });
      const childFlatFieldMetadata = findFlatEntityByIdInFlatEntityMaps({
        flatEntityMaps: flatFieldMetadataMaps,
        flatEntityId: flatFieldMetadata.relationTargetFieldMetadataId,
      });

      if (
        !isDefined(childFlatObjectMetadata) ||
        !isDefined(childFlatFieldMetadata) ||
        !isMorphOrRelationFlatFieldMetadata(childFlatFieldMetadata) ||
        !isManyToOneFlatFieldMetadata(childFlatFieldMetadata)
      ) {
        return [];
      }

      return [
        {
          kind: 'children' as const,
          fieldMetadataId: flatFieldMetadata.id,
          childJoinColumnName: computeMorphOrRelationFieldJoinColumnName({
            name: childFlatFieldMetadata.name,
          }),
          childFlatObjectMetadata,
        },
      ];
    });

export const resolveInheritedReadabilityParents = ({
  flatObjectMetadata,
  flatFieldMetadataMaps,
  flatObjectMetadataMaps,
}: {
  flatObjectMetadata: FlatObjectMetadata;
  flatFieldMetadataMaps: FlatEntityMaps<OrmFlatFieldMetadata>;
  flatObjectMetadataMaps: FlatEntityMaps<FlatObjectMetadata>;
}): InheritedReadabilityParent[] => {
  const relationFlatFieldMetadatas = getRelationFlatFieldMetadatasOfObject({
    flatObjectMetadata,
    flatFieldMetadataMaps,
  });
  const declaredFlatFieldMetadatas = (
    flatObjectMetadata.readabilityParentFieldUniversalIdentifiers ?? []
  ).flatMap((universalIdentifier) => {
    if (
      isDefined(
        flatFieldMetadataMaps.byUniversalIdentifier[universalIdentifier],
      )
    ) {
      return relationFlatFieldMetadatas.filter(
        (field) => field.universalIdentifier === universalIdentifier,
      );
    }

    return resolveLegacyTarget({
      flatObjectMetadata,
      flatObjectMetadataMaps,
      relationFlatFieldMetadatas,
      declaredIdentifier: universalIdentifier,
    });
  });

  return [
    ...resolveColumnParents({
      relationFlatFieldMetadatas,
      declaredFlatFieldMetadatas,
      flatObjectMetadataMaps,
    }),
    ...resolveChildrenParents({
      declaredFlatFieldMetadatas,
      flatFieldMetadataMaps,
      flatObjectMetadataMaps,
    }),
  ];
};
