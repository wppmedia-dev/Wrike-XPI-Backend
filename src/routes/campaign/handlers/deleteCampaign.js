import {
  deleteFolder,
  getCustomFields,
  getDatahubCustomFields,
} from "../../../utils/wrike";
import { translateDatahubRecordId } from "../utils/datahubRecordTranslator";
export const DeleteCampaign = (wrikeToken, params, environmentName) => {
  return new Promise(async (resolve, reject) => {
    try {
      if (!wrikeToken)
        return reject({
          statusCode: 403,
          message:
            "Failed authorization! User is not authorized to access the service.",
        });

      // Variable Declaration
      const { campaignId: folderId } = params;

      if (!folderId)
        return reject({
          statusCode: 400,
          message:
            "Missing parameter! Required parameter is missing for the requested operation.",
        });

      const datahubCustomFieldsData = await getDatahubCustomFields(
        wrikeToken,
        null,
        false,
        true,
        null,
        environmentName,
      );

      // Get folder data
      const wrikeFolderData = await deleteFolder(wrikeToken, folderId);

      // Sending folder update error response
      if (wrikeFolderData?.errorDescription) {
        return reject({ message: wrikeFolderData?.errorDescription });
      }

      // // Sending final response
      // resolve({
      //   message: "Campaign deleted successfully.",
      //   data: {
      //     type: "Campaign",
      //   },
      // });

      const folderCustomFieldValues = {};

      // The folder is already gone here, so a failed lookup only skips the
      // translation of linked values; it must not report the delete as failed.
      const customFieldsMaster = await getCustomFields(wrikeToken).catch(
        () => null,
      );
      const cfMap = new Map(
        (customFieldsMaster?.data || []).map((cf) => [cf.id, cf]),
      );

      for (const [key, value] of Object.entries(datahubCustomFieldsData)) {
        if (!value.isReadable || !value.isCampaignField) continue;

        let cfValue, cfData;
        switch (value.xpiFieldType) {
          case "Wrike API Built-in Field":
            cfValue = wrikeFolderData?.data[0][value?.cfId];
            break;
          case "Wrike API Metadata Field":
            cfValue =
              wrikeFolderData?.data[0]?.metadata?.find(
                (field) => field.key === value?.cfId,
              )?.value ?? "";
            break;
          case "Wrike Custom Field":
            cfData =
              wrikeFolderData?.data[0]?.customFields?.find(
                (field) => field.id === value.cfId,
              ) ?? "";
            cfValue = cfData?.value ?? "";
            break;
          default:
            cfValue = "";
        }

        if (cfValue && cfValue.startsWith("[") && cfValue.endsWith("]")) {
          const cfMetaData = cfMap.get(cfData?.id);
          const databaseId =
            cfMetaData?.settings?.linkToDatabaseInfo?.dataHubDatabaseId;

          if (databaseId) {
            cfValue = await translateDatahubRecordId(
              wrikeToken,
              databaseId,
              cfValue,
            );
          }
        }

        // if (value.isReadable && value.isCampaignField)
        folderCustomFieldValues[key] = cfValue;
      }

      // Sending final response
      resolve({
        message: "Campaign deleted successfully.",
        data: {
          type: "Campaign",
          ...folderCustomFieldValues,
        },
      });
    } catch (err) {
      console.log(err?.message || err);
      // Deliberate errors carry a statusCode and a user-facing message; pass
      // them through instead of masking as fatal.
      if (err?.statusCode) return reject(err);
      reject({
        message:
          "Fatal error Unexpected error occurred and service is unable complete the request.",
        details: err,
      });
    }
  });
};
